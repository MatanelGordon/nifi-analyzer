import { randomBytes, randomUUID } from 'node:crypto';
import { createNiFiClient, type NiFiClient, type NiFiClientOptions } from '../nifi/client.js';
import type { NiFiInfo } from '../nifi/model.js';
import { getInfo } from '../nifi/reads.js';
import type { SignInRequest } from '../shared/api.js';

/** One signed-in NiFi user. The password lives only inside the client, in memory. */
export interface Connection {
	/** Same NiFi and same user. Analyses belong to this, not to one browser. */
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
	close(): void;
}

interface Session { readonly connection: SignedIn; readonly lastUsedAt: number }

const SESSION_IDLE_MS = 12 * 3_600_000;
const SWEEP_INTERVAL_MS = 10 * 60_000;

/** What the person who runs the server decides, so it is not part of the request. */
export type ConnectionSettings = Pick<NiFiClientOptions, 'caFile' | 'localhostAddress'>;

/** Signs in to NiFi. */
export async function openConnection(request: SignInRequest, { caFile, localhostAddress }: ConnectionSettings): Promise<Connection> {
	const client = createNiFiClient({ ...request, caFile, localhostAddress });
	await client.login();
	return { owner: JSON.stringify([client.url, client.username]), client, nifi: await getInfo(client) };
}

export function createConnectionRegistry(settings: ConnectionSettings): ConnectionRegistry {
	const sessions = new Map<string, Session>();
	const isIdle = (session: Session): boolean => Date.now() - session.lastUsedAt > SESSION_IDLE_MS;
	// Nobody comes back with a forgotten cookie, so without this the password would stay in memory.
	const sweeper = setInterval(() => {
		for (const [id, session] of sessions) if (isIdle(session)) sessions.delete(id);
	}, SWEEP_INTERVAL_MS);
	sweeper.unref();

	return {
		async signIn(request) {
			const connection = { ...await openConnection(request, settings), key: randomUUID() };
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
		close: () => clearInterval(sweeper),
	};
}
