import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { handleError } from './http.js';

export interface WebAppOptions {
	/** The built page. */
	readonly webRoot: string;
	/** Whether a proxy sits in front, whose X-Forwarded headers can be believed. */
	readonly trustProxy: boolean;
	/** Addresses the page asks for every few seconds. Only logged when they fail, or they would drown everything else. */
	readonly quietPaths: readonly string[];
	readonly addRoutes: (app: Express) => void;
}

/** Like “tiny”, but without the query, which can hold a password. */
const LOG_FORMAT: morgan.FormatFn = (tokens, req, res) => [
	tokens.method?.(req, res), tokens.url?.(req, res)?.split('?')[0], tokens.status?.(req, res), tokens['response-time']?.(req, res), 'ms',
].join(' ');

/** What every server of this family has in common: security headers, a log, a health check and the page. */
export function createWebApp({ webRoot, trustProxy, quietPaths, addRoutes }: WebAppOptions): Express {
	const quiet = new Set(['/health', ...quietPaths]);
	const app = express();
	app.disable('x-powered-by');
	// The proxy right in front of the app adds the real address and protocol of the browser.
	if (trustProxy) app.set('trust proxy', 1);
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
	app.use(morgan(LOG_FORMAT, { skip: (req, res) => res.statusCode < 400 && quiet.has((req as express.Request).originalUrl) }));
	app.get('/health', (_req, res) => void res.json({ status: 'ok' }));

	addRoutes(app);

	if (existsSync(webRoot)) {
		app.use(express.static(webRoot, { index: 'index.html', setHeaders: cacheHeaders }));
		// The page handles its own addresses, so reloading one of them must return the page.
		// With `root`, because Express would refuse a path that has a folder such as .local in it.
		app.get(/^\/(?!api\/)[^.]*$/, (_req, res) => void res.sendFile('index.html', { root: webRoot, headers: { 'Cache-Control': 'no-cache' } }));
	} else {
		app.get('/', (_req, res) => void res.status(503).type('text').send('The web page is not built. Run "pnpm build", or use "pnpm dev".'));
	}
	app.use(handleError);
	return app;
}

/** Built files have a hash in their name and never change. The page itself must stay fresh. */
function cacheHeaders(res: express.Response, filePath: string): void {
	const isHashed = filePath.includes(`${path.sep}assets${path.sep}`);
	res.setHeader('Cache-Control', isHashed ? 'public, max-age=31536000, immutable' : 'no-cache');
}
