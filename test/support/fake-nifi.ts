/**
 * An HTTP server that behaves like NiFi's REST API, for the endpoints `src/nifi` uses.
 *
 * It keeps run states and revisions, so a test can check what was really written, and it can
 * be told to fail, be slow, drop connections or expire its tokens.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { bulletinEntity } from './fake-entities.js';
import { createFakeFlow, createIds } from './fake-flow.js';
import { HttpReply, type FakeRequest, type Fault } from './fake-http.js';
import { createFakeProvenance, type FakeNode } from './fake-provenance.js';
import { createFakeRegistry } from './fake-registry.js';
import { createRoutes, type Route } from './fake-routes.js';

export interface FakeNiFiOptions {
	readonly version?: string;
	/** Names of the nodes. Standalone when left out. */
	readonly nodes?: readonly string[];
	/** Less than the number of nodes when some have dropped out. */
	readonly connectedNodes?: number;
	/** Unsecured when left out. */
	readonly login?: { readonly username: string; readonly password: string; readonly tokenLifetimeMs?: number };
	readonly timezone?: string;
	/** Older versions do not list controller services in search results. */
	readonly searchFindsServices?: boolean;
}

export interface FakeBulletin { readonly sourceId: string; readonly sourceName: string; readonly groupId: string | null; readonly message: string; readonly level?: string; readonly nodeAddress?: string }
export type FakeNiFi = Awaited<ReturnType<typeof startFakeNiFi>>;

/** Returns what is sent instead of `body`. */
export type Garble = (body: unknown, request: FakeRequest) => unknown;

export const REJECTED_HOST_PAGE = '<h1>System Error</h1>\n<h2>The request contained an invalid host header [<code>nifi:8443</code>] in the request [<code>/nifi-api</code>]. Check for request manipulation or third-party intercept.</h2>';
const TOKEN_LIFETIME_MS = 8 * 3_600_000;

export async function startFakeNiFi(options: FakeNiFiOptions = {}) {
	const nextId = createIds();
	const version = options.version ?? '1.28.0';
	const nodes: readonly FakeNode[] = (options.nodes ?? []).map((address, i) => ({ id: `${'abcdef'[i] ?? 'a'}0de0000-0000-4000-8000-00000000000${i + 1}`, address, apiPort: 8080 }));

	const flow = createFakeFlow(nextId);
	const registry = createFakeRegistry(Number.parseInt(version, 10));
	const provenance = createFakeProvenance(nextId, id => {
		const component = flow.endOf(id);
		return component ? { componentName: component.name, componentType: component.kind, groupId: component.groupId } : { componentName: id };
	});
	provenance.configure({ nodes });

	const histories = new Map<string, object>();
	let bulletins: readonly FakeBulletin[] = [];
	let requests: readonly FakeRequest[] = [];
	let faults: ReadonlyArray<Fault & { readonly left: number }> = [];
	let garble: Garble | null = null;
	let tokens: ReadonlySet<string> = new Set();
	let logins = 0;
	let atOnce = 0;
	let mostAtOnce = 0;
	let password = options.login?.password;

	const routes: readonly Route[] = createRoutes({
		version, nodes, flow, registry, provenance, histories, nextId,
		connectedNodes: options.connectedNodes ?? nodes.length,
		timezone: options.timezone ?? 'UTC',
		searchFindsServices: options.searchFindsServices ?? true,
		bulletins: () => bulletins.map((b, i) => bulletinEntity(i + 1, b)),
	});

	function logIn(request: FakeRequest): HttpReply {
		if (!options.login) throw new HttpReply(409, 'Access tokens are only issued over HTTPS.');
		logins++;
		const form = new URLSearchParams(String(request.body));
		if (form.get('username') !== options.login.username || form.get('password') !== password) throw new HttpReply(400, 'The supplied username and password are not valid.');
		const token = createToken(options.login.username, Date.now() + (options.login.tokenLifetimeMs ?? TOKEN_LIFETIME_MS), logins);
		tokens = new Set([...tokens, token]);
		// The first cookie is NiFi's own. The second one is what a load balancer in front of a cluster adds.
		return new HttpReply(201, token, { 'Set-Cookie': [`__Secure-Request-Token=${nextId()}; Path=/; Secure; HttpOnly`, 'AFFINITY=node-1; Path=/'] });
	}

	function handle(request: FakeRequest): HttpReply {
		if (request.method === 'POST' && request.path === '/access/token') return logIn(request);
		if (options.login && !tokens.has(String(request.headers.authorization ?? '').replace('Bearer ', ''))) throw new HttpReply(401, 'Unauthorized');
		// Sending this cookie back switches on NiFi's cross-site check, which wants a matching header.
		if (request.method !== 'GET' && String(request.headers.cookie ?? '').includes('__Secure-Request-Token')) throw new HttpReply(403, 'Forbidden');
		for (const { method, path, reply } of routes) {
			const match = method === request.method ? path.exec(request.path) : null;
			if (match) return reply(request, ...match.slice(1).map(decodeURIComponent));
		}
		throw new HttpReply(404, `No endpoint for ${request.method} ${request.path}`);
	}

	function takeFault(request: FakeRequest): Fault | undefined {
		const index = faults.findIndex(f => f.left > 0 && (f.method ?? request.method) === request.method && f.path.test(request.path));
		faults = faults.map((fault, i) => i === index ? { ...fault, left: fault.left - 1 } : fault);
		return faults[index];
	}

	const garbled = (request: FakeRequest, reply: HttpReply): HttpReply =>
		garble && typeof reply.body === 'object' ? new HttpReply(reply.status, garble(reply.body, request), reply.headers) : reply;

	async function respond(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
		const request = await readRequest(incoming);
		requests = [...requests, request];
		const fault = takeFault(request);
		if (fault?.delayMs) await wait(fault.delayMs, undefined, { ref: false });
		if (fault?.reset) return void incoming.socket.destroy();
		send(outgoing, fault?.status !== undefined || fault?.body !== undefined
			? new HttpReply(fault.status ?? 200, fault.body ?? '', { 'Content-Type': fault.contentType ?? 'text/plain', ...fault.headers })
			: garbled(request, catchReply(() => handle(request))));
	}

	const server = createServer((incoming, outgoing) => {
		mostAtOnce = Math.max(mostAtOnce, ++atOnce);
		outgoing.once('close', () => { atOnce--; });
		void respond(incoming, outgoing);
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		nodes, flow, registry, provenance,
		/** Everything that was asked so far, in order. */
		get requests(): readonly FakeRequest[] { return requests; },
		/** Requests that change something, without logins and provenance queries. */
		get changes(): readonly string[] {
			return requests.filter(r => r.method !== 'GET' && !/^\/(access|provenance)/.test(r.path)).map(r => `${r.method} ${r.path}`);
		},
		get logins(): number { return logins; },
		/** The most requests that were open at the same time. */
		get mostAtOnce(): number { return mostAtOnce; },
		count: (method: string, path: RegExp): number => requests.filter(r => r.method === method && path.test(r.path)).length,
		fail: (...more: readonly Fault[]): void => { faults = [...faults, ...more.map(fault => ({ ...fault, left: fault.times ?? Infinity }))]; },
		recover: (): void => { faults = []; },
		/** Changes every JSON answer from now on. */
		garble: (change: Garble | null): void => { garble = change; },
		expireTokens: (): void => { tokens = new Set(); },
		changePassword: (next: string): void => { password = next; },
		setBulletins: (next: readonly FakeBulletin[]): void => { bulletins = next; },
		setHistory: (processorId: string, history: object): void => void histories.set(processorId, history),
		stop: (): Promise<void> => stop(server),
	};
}

async function readRequest(incoming: IncomingMessage): Promise<FakeRequest> {
	const chunks: Buffer[] = [];
	for await (const chunk of incoming) chunks.push(chunk as Buffer);
	const text = Buffer.concat(chunks).toString('utf8');
	const url = new URL(incoming.url ?? '/', 'http://fake');
	const isJson = incoming.headers['content-type']?.includes('json') ?? false;
	return {
		method: incoming.method ?? 'GET',
		path: url.pathname.replace(/^.*\/nifi-api/, ''),
		query: Object.fromEntries(url.searchParams),
		headers: incoming.headers,
		body: isJson && text ? JSON.parse(text) as unknown : text,
	};
}

function catchReply(work: () => HttpReply): HttpReply {
	try {
		return work();
	} catch (error) {
		if (error instanceof HttpReply) return error;
		throw error;
	}
}

function send(outgoing: ServerResponse, { status, body, headers }: HttpReply): void {
	if (outgoing.destroyed) return;
	const isText = typeof body === 'string';
	outgoing.writeHead(status, { 'Content-Type': isText ? 'text/plain' : 'application/json', ...headers });
	outgoing.end(isText ? body : JSON.stringify(body));
}

/** Shaped like a JWT. Nobody checks the signature. */
function createToken(username: string, expiresAt: number, serial: number): string {
	const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');
	return `${part({ alg: 'none' })}.${part({ sub: username, exp: Math.floor(expiresAt / 1000), jti: serial })}.signature`;
}

function stop(server: Server): Promise<void> {
	server.closeAllConnections();
	return new Promise(resolve => server.close(() => resolve()));
}
