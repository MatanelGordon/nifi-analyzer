import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { Request, RequestHandler, Response } from 'express';
import type { Connection } from '../server/connections.js';
import type { McpContext } from './context.js';
import { createMcpServer } from './server.js';

export interface McpHttpOptions {
	readonly connectionFor: (token: string | undefined) => Promise<Connection | null>;
	readonly contextFor: (connection: Connection) => McpContext;
}

export interface McpEndpoint {
	readonly handler: RequestHandler;
	/** Ends the sessions of a user whose token was revoked. */
	disconnect(owner: string): void;
	close(): void;
}

interface McpSession { readonly owner: string; readonly transport: StreamableHTTPServerTransport; readonly lastUsedAt: number }

const IDLE_MS = 8 * 3_600_000;
const SWEEP_INTERVAL_MS = 10 * 60_000;
const MAX_SESSIONS = 200;
/** One user with a client that never says goodbye must not push out the others. */
const MAX_SESSIONS_PER_OWNER = 20;
/** JSON-RPC codes for errors outside a tool call. */
const UNAUTHORIZED = -32001;
const SESSION_NOT_FOUND = -32001;
const BAD_REQUEST = -32000;

/** The MCP endpoint (Streamable HTTP). Every request needs a token, not just the first. */
export function createMcpEndpoint({ connectionFor, contextFor }: McpHttpOptions): McpEndpoint {
	/** Least recently used first. */
	const sessions = new Map<string, McpSession>();
	const touch = (id: string, session: Omit<McpSession, 'lastUsedAt'>): void => {
		sessions.delete(id);
		sessions.set(id, { ...session, lastUsedAt: Date.now() });
	};

	const end = (id: string): void => {
		const session = sessions.get(id);
		sessions.delete(id);
		void session?.transport.close();
	};
	const sweeper = setInterval(() => {
		for (const [id, session] of sessions) if (Date.now() - session.lastUsedAt > IDLE_MS) end(id);
	}, SWEEP_INTERVAL_MS);
	sweeper.unref();

	async function open(connection: Connection): Promise<StreamableHTTPServerTransport> {
		const own = [...sessions].filter(([, session]) => session.owner === connection.owner);
		const [oldest] = own.length >= MAX_SESSIONS_PER_OWNER ? own : sessions.size >= MAX_SESSIONS ? [...sessions] : [];
		if (oldest) end(oldest[0]);
		const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
			sessionIdGenerator: randomUUID,
			onsessioninitialized: id => touch(id, { owner: connection.owner, transport }),
			onsessionclosed: id => void sessions.delete(id),
		});
		await createMcpServer(contextFor(connection)).connect(transport as Parameters<ReturnType<typeof createMcpServer>['connect']>[0]);
		return transport;
	}

	return {
		async handler(req, res) {
			const connection = await connectionFor(bearerToken(req));
			if (!connection) {
				res.setHeader('WWW-Authenticate', 'Bearer');
				return fail(res, 401, UNAUTHORIZED, 'This key is missing or no longer valid. Create a new one in NiFi Analyzer, on the page Connect AI.');
			}
			const id = req.header('mcp-session-id');
			if (!id) {
				if (req.method !== 'POST' || !isInitializeRequest(req.body)) return fail(res, 400, BAD_REQUEST, 'Start with an initialize request.');
				return (await open(connection)).handleRequest(req, res, req.body);
			}
			const session = sessions.get(id);
			// 404 tells the client to start over, for example after a restart of this server.
			if (session?.owner !== connection.owner) return fail(res, 404, SESSION_NOT_FOUND, 'Session not found.');
			touch(id, session);
			return session.transport.handleRequest(req, res, req.body);
		},
		disconnect(owner) {
			for (const [id, session] of sessions) if (session.owner === owner) end(id);
		},
		close() {
			clearInterval(sweeper);
			for (const id of [...sessions.keys()]) end(id);
		},
	};
}

function bearerToken(req: Request): string | undefined {
	return /^Bearer\s+(\S+)$/i.exec(req.header('authorization') ?? '')?.[1];
}

function fail(res: Response, status: number, code: number, message: string): void {
	res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}
