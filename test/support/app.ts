import type { AddressInfo } from 'node:net';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/server/app.js';
import { REQUEST_HEADER } from '../../src/server/http.js';
import type { App } from '../../src/server/serve.js';
import type { SessionInfo } from '../../src/shared/api.js';
import type { Resources } from './cleanup.js';
import { LOGIN } from './client.js';
import type { FakeNiFi } from './fake-nifi.js';

export interface Reply {
	readonly status: number;
	readonly headers: Headers;
	/** Parsed JSON, or the text when it is none. */
	readonly body: unknown;
}

export interface Browser {
	/** A path under `/api`, such as `/session`. */
	get(path: string): Promise<Reply>;
	post(path: string, body?: unknown): Promise<Reply>;
	delete(path: string): Promise<Reply>;
	/** Anything else: full control over method, headers and body. Keeps the cookies. */
	fetch(path: string, init?: RequestInit): Promise<Reply>;
	signIn(nifi: FakeNiFi, login?: Partial<typeof LOGIN>): Promise<Reply & { readonly body: SessionInfo }>;
	readonly cookies: ReadonlyMap<string, string>;
}

export interface RunningApp { readonly url: string; readonly dataDir: string; browser(): Browser }

/** The whole application on a free port, set up from environment variables as in production. */
export async function startApp(resources: Resources, env: Readonly<Record<string, string>> = {}): Promise<RunningApp> {
	const dataDir = env.DATA_DIR ?? resources.tempDir();
	return { dataDir, ...await run(resources, createApp(loadConfig({ DATA_DIR: dataDir, ...env }))) };
}

/** Any app of this family, until the test ends. */
export async function run(resources: Resources, app: App): Promise<Omit<RunningApp, 'dataDir'>> {
	const server = app.express.listen(0, '127.0.0.1');
	await new Promise(resolve => server.once('listening', resolve));
	resources.defer(() => new Promise(resolve => {
		app.close();
		server.close(resolve);
		server.closeAllConnections();
	}));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return { url, browser: () => createBrowser(url) };
}

function createBrowser(origin: string): Browser {
	const cookies = new Map<string, string>();

	const send = async (path: string, init: RequestInit = {}): Promise<Reply> => {
		const headers = new Headers(init.headers);
		if (cookies.size > 0) headers.set('cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '));
		const response = await fetch(`${origin}${path}`, { ...init, headers });
		for (const cookie of response.headers.getSetCookie()) {
			const [name = '', value = ''] = cookie.split(';')[0]?.split('=') ?? [];
			if (value) cookies.set(name, value);
			else cookies.delete(name);
		}
		const text = await response.text();
		const isJson = response.headers.get('content-type')?.includes('json');
		return { status: response.status, headers: response.headers, body: isJson ? JSON.parse(text) : text };
	};
	const own = { [REQUEST_HEADER]: '1' };
	const post = (path: string, body?: unknown): Promise<Reply> => send(`/api${path}`, {
		method: 'POST', headers: { ...own, 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }),
	});

	return {
		cookies,
		fetch: send,
		get: path => send(`/api${path}`),
		post,
		delete: path => send(`/api${path}`, { method: 'DELETE', headers: own }),
		signIn: async (nifi, login) => await post('/session', { url: nifi.url, ...LOGIN, ...login }) as Reply & { readonly body: SessionInfo },
	};
}
