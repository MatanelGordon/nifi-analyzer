import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AppConfig } from '../config.js';
import { createNiFiClient, REFUSED_LOGIN_PAUSE_MS, type NiFiClient } from '../nifi/client.js';
import { NiFiError } from '../nifi/errors.js';
import type { NiFiInfo } from '../nifi/model.js';
import { getInfo } from '../nifi/reads.js';
import type { McpTokenInfo, SignInRequest } from '../shared/api.js';

/** One signed-in NiFi user. The password lives only inside the client, in memory. */
export interface Connection {
	/** Same NiFi and same user. Analyses and approvals belong to this, not to one browser. */
	readonly owner: string;
	readonly client: NiFiClient;
	readonly nifi: NiFiInfo;
}

export interface SignedIn extends Connection {
	/** Names the session without giving access to it. See `SessionInfo`. */
	readonly key: string;
}

export interface ConnectionRegistry {
	signIn(request: SignInRequest): Promise<{ readonly sessionId: string; readonly connection: SignedIn }>;
	/** `isUse: false` looks without counting as activity, for what the page repeats by itself. */
	session(sessionId: string | undefined, options?: { readonly isUse?: boolean }): SignedIn | null;
	signOut(sessionId: string | undefined): void;
	/** Replaces the token this user had before. */
	createMcpToken(connection: Connection): string;
	revokeMcpToken(owner: string): void;
	mcpTokenInfo(owner: string): McpTokenInfo;
	mcpConnection(token: string | undefined): Promise<Connection | null>;
	close(): void;
}

interface Session { readonly connection: SignedIn; readonly lastUsedAt: number }
interface McpAccess { readonly connection: Connection; readonly createdAt: number; readonly lastUsedAt: number | null }

const SESSION_IDLE_MS = 12 * 3_600_000;
const MCP_TOKEN_IDLE_MS = 7 * 24 * 3_600_000;
const SWEEP_INTERVAL_MS = 10 * 60_000;
export const MCP_TOKEN_PREFIX = 'nifi_';

export function createConnectionRegistry(config: AppConfig): ConnectionRegistry {
	const sessions = new Map<string, Session>();
	/** Keyed by a hash, so the tokens themselves are not kept. */
	const mcpAccess = new Map<string, McpAccess>();
	let configured: Promise<Connection> | null = null;

	async function connect(request: SignInRequest): Promise<Connection> {
		const client = createNiFiClient({
			url: request.url, username: request.username, password: request.password,
			verifyTls: request.verifyTls, caFile: config.nifi.caFile,
		});
		await client.login();
		return { owner: JSON.stringify([client.url, client.username]), client, nifi: await getInfo(client) };
	}

	/** The connection for MCP_TOKEN, opened on first use and retried after a failure. */
	function configuredConnection(): Promise<Connection> {
		const attempt = configured ?? connect({
			url: config.nifi.url ?? '', username: config.nifi.username ?? '', password: config.nifi.password ?? '',
			verifyTls: config.nifi.verifyTls,
		});
		configured = attempt;
		attempt.catch((error: unknown) => {
			const retry = (): void => { if (configured === attempt) configured = null; };
			if (error instanceof NiFiError && error.kind === 'credentials') setTimeout(retry, REFUSED_LOGIN_PAUSE_MS).unref();
			else retry();
		});
		return attempt;
	}

	const revoke = (owner: string): void => {
		for (const [key, access] of mcpAccess) if (access.connection.owner === owner) mcpAccess.delete(key);
	};

	const isIdle = (session: Session): boolean => Date.now() - session.lastUsedAt > SESSION_IDLE_MS;
	const isUnused = (access: McpAccess): boolean => Date.now() - (access.lastUsedAt ?? access.createdAt) > MCP_TOKEN_IDLE_MS;
	// Nobody comes back with a forgotten cookie, so without this the password would stay in memory.
	const sweeper = setInterval(() => {
		for (const [id, session] of sessions) if (isIdle(session)) sessions.delete(id);
		for (const [key, access] of mcpAccess) if (isUnused(access)) mcpAccess.delete(key);
	}, SWEEP_INTERVAL_MS);
	sweeper.unref();

	return {
		async signIn(request) {
			const connection = { ...await connect(request), key: randomUUID() };
			const sessionId = randomBytes(32).toString('base64url');
			sessions.set(sessionId, { connection, lastUsedAt: Date.now() });
			return { sessionId, connection };
		},
		session(sessionId, { isUse = true } = {}) {
			const session = sessionId ? sessions.get(sessionId) : undefined;
			if (!sessionId || !session) return null;
			if (isIdle(session)) {
				sessions.delete(sessionId);
				return null;
			}
			if (isUse) sessions.set(sessionId, { ...session, lastUsedAt: Date.now() });
			return session.connection;
		},
		signOut(sessionId) {
			if (sessionId) sessions.delete(sessionId);
		},
		createMcpToken(connection) {
			revoke(connection.owner);
			const token = `${MCP_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
			mcpAccess.set(hash(token), { connection, createdAt: Date.now(), lastUsedAt: null });
			return token;
		},
		revokeMcpToken: revoke,
		mcpTokenInfo(owner) {
			const access = [...mcpAccess.values()].find(entry => entry.connection.owner === owner);
			return { active: access !== undefined, createdAt: access?.createdAt ?? null, lastUsedAt: access?.lastUsedAt ?? null, readOnly: config.mcp.readOnly };
		},
		async mcpConnection(token) {
			if (!token) return null;
			if (config.mcp.token && safeEqual(token, config.mcp.token)) return configuredConnection();
			const key = hash(token);
			const access = mcpAccess.get(key);
			if (!access) return null;
			if (isUnused(access)) {
				mcpAccess.delete(key);
				return null;
			}
			mcpAccess.set(key, { ...access, lastUsedAt: Date.now() });
			return access.connection;
		},
		close: () => clearInterval(sweeper),
	};
}

function hash(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
	return timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}
