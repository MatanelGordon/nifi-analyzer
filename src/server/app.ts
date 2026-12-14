import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import express, { type Express } from 'express';
import { createJobManager } from '../analysis/jobs.js';
import { PROJECT_ROOT, type AppConfig } from '../config.js';
import { createApi } from './api.js';
import { createConnectionRegistry } from './connections.js';
import { HttpError } from './http.js';
import { createLlmDoc, type LlmDoc } from './llm-doc.js';
import { rateLimit } from './rate-limit.js';
import type { App } from './serve.js';
import { createWebApp } from './web-app.js';

const WEB_ROOT = path.join(PROJECT_ROOT, 'dist', 'web');

export function createApp(config: AppConfig): App {
	const connections = createConnectionRegistry({ caFile: config.nifi.caFile });
	const jobs = createJobManager({ dataDir: config.dataDir, ttlMs: config.analysisTtlMs, maxParallel: config.maxParallelAnalyses });
	return {
		express: createWebApp({
			webRoot: WEB_ROOT,
			trustProxy: config.trustProxy,
			quietPaths: ['/api/status'],
			addRoutes(app) {
				app.use('/api', express.json({ limit: '1mb' }), createApi({ config, connections, jobs }));
				addLlmDoc(app, createLlmDoc(config.dataDir), config.llmUpdatePassword);
			},
		}),
		close() {
			jobs.close();
			connections.close();
		},
	};
}

function addLlmDoc(app: Express, llmDoc: LlmDoc, password: string | undefined): void {
	app.get('/llm.md', async (_req, res) => void res.type('text/markdown').send(await llmDoc.read()));
	app.post('/update-llm', rateLimit(10, 60_000), express.text({ type: () => true, limit: '10mb' }), async (req, res) => {
		if (!password) throw new HttpError(404, 'This is switched off. Set the PASSWORD variable to allow it.');
		if (!matches(req.query.password, password)) throw new HttpError(401, 'The password is wrong.');
		if (typeof req.body !== 'string' || !req.body.trim()) throw new HttpError(400, 'Send the new text as the request body.');
		await llmDoc.write(req.body);
		res.json({ success: true });
	});
}

function matches(given: unknown, expected: string): boolean {
	if (typeof given !== 'string') return false;
	const [a, b] = [Buffer.from(given), Buffer.from(expected)];
	return a.length === b.length && timingSafeEqual(a, b);
}
