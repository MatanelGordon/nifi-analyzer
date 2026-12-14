import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { createJobManager } from '../analysis/jobs.js';
import { createApprovalStore } from '../changes/approvals.js';
import { PROJECT_ROOT, type AppConfig } from '../config.js';
import { createMcpEndpoint } from '../mcp/http.js';
import { createApi } from './api.js';
import { createConnectionRegistry } from './connections.js';
import { handleError, HttpError } from './http.js';
import { createLlmDoc } from './llm-doc.js';
import { rateLimit } from './rate-limit.js';

export interface App { readonly express: Express; close(): void }

const WEB_ROOT = path.join(PROJECT_ROOT, 'dist', 'web');
const HOUSEKEEPING_PATHS = new Set(['/health', '/api/status', '/api/changes']);
/** Like “tiny”, but without the query, which holds the password of /update-llm. */
const LOG_FORMAT: morgan.FormatFn = (tokens, req, res) => [
	tokens.method?.(req, res), tokens.url?.(req, res)?.split('?')[0], tokens.status?.(req, res), tokens['response-time']?.(req, res), 'ms',
].join(' ');

export function createApp(config: AppConfig): App {
	const connections = createConnectionRegistry(config);
	const jobs = createJobManager({ dataDir: config.dataDir, ttlMs: config.analysisTtlMs, maxParallel: config.maxParallelAnalyses });
	const approvals = createApprovalStore({ onAudit: entry => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry })) });
	const llmDoc = createLlmDoc(config.dataDir);
	const mcp = createMcpEndpoint({
		connectionFor: token => connections.mcpConnection(token),
		contextFor: ({ owner, client }) => ({
			owner, client, jobs, approvals, schemaDoc: llmDoc.read, approval: config.mcp.approval, readOnly: config.mcp.readOnly,
		}),
	});

	const app = express();
	app.disable('x-powered-by');
	// The proxy right in front of the app adds the real address and protocol of the browser.
	if (config.trustProxy) app.set('trust proxy', 1);
	app.use(helmet({
		contentSecurityPolicy: {
			directives: {
				defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'"],
				frameAncestors: ["'none'"],
				// The app is usually served over plain HTTP inside a company network.
				upgradeInsecureRequests: null,
			},
		},
		strictTransportSecurity: false,
		crossOriginOpenerPolicy: false,
		originAgentCluster: false,
	}));
	// The page asks for these every few seconds, which would drown everything else.
	app.use(morgan(LOG_FORMAT, { skip: (req, res) => res.statusCode < 400 && HOUSEKEEPING_PATHS.has((req as express.Request).originalUrl) }));

	app.get('/health', (_req, res) => void res.json({ status: 'ok' }));
	app.all('/mcp', express.json({ limit: '4mb' }), mcp.handler);
	app.use('/api', express.json({ limit: '1mb' }), createApi({ config, connections, jobs, approvals, mcp }));

	app.get('/llm.md', async (_req, res) => void res.type('text/markdown').send(await llmDoc.read()));
	app.post('/update-llm', rateLimit(10, 60_000), express.text({ type: () => true, limit: '10mb' }), async (req, res) => {
		if (!config.llmUpdatePassword) throw new HttpError(404, 'This is switched off. Set the PASSWORD variable to allow it.');
		if (!matches(req.query.password, config.llmUpdatePassword)) throw new HttpError(401, 'The password is wrong.');
		if (typeof req.body !== 'string' || !req.body.trim()) throw new HttpError(400, 'Send the new text as the request body.');
		await llmDoc.write(req.body);
		res.json({ success: true });
	});

	if (existsSync(WEB_ROOT)) {
		app.use(express.static(WEB_ROOT, { index: 'index.html', setHeaders: cacheHeaders }));
		// The page handles its own addresses, so reloading one of them must return the page.
		app.get(/^\/(?!api\/|mcp$)[^.]*$/, (_req, res) => void res.sendFile(path.join(WEB_ROOT, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }));
	} else {
		app.get('/', (_req, res) => void res.status(503).type('text').send('The web page is not built. Run "pnpm build", or use "pnpm dev".'));
	}
	app.use(handleError);

	return {
		express: app,
		close() {
			mcp.close();
			approvals.close();
			jobs.close();
			connections.close();
		},
	};
}

/** Built files have a hash in their name and never change. The page itself must stay fresh. */
function cacheHeaders(res: express.Response, filePath: string): void {
	const isHashed = filePath.includes(`${path.sep}assets${path.sep}`);
	res.setHeader('Cache-Control', isHashed ? 'public, max-age=31536000, immutable' : 'no-cache');
}

function matches(given: unknown, expected: string): boolean {
	if (typeof given !== 'string') return false;
	const [a, b] = [Buffer.from(given), Buffer.from(expected)];
	return a.length === b.length && timingSafeEqual(a, b);
}
