import type { ApiError, SessionInfo, SignInRequest } from './types.js';

export class RequestError extends Error {
	constructor(message: string, readonly status: number, readonly kind?: ApiError['kind']) {
		super(message);
		this.name = 'RequestError';
	}
	get isSignedOut(): boolean { return this.kind === 'signed-out'; }
}

const signedOutListeners = new Set<(reason: string) => void>();

/** Called when the server no longer knows this tab, whichever request found out. */
export function onSignedOut(listener: (reason: string) => void): () => void {
	signedOutListeners.add(listener);
	return () => void signedOutListeners.delete(listener);
}

/** What the server calls a page that does not belong to a sign-in yet. */
const NO_SESSION = '1';
/**
 * The cookie belongs to the whole browser. The key says which sign-in this tab is about, so that
 * the server refuses a tab that still shows another NiFi than the one the cookie now leads to.
 */
let sessionKey = NO_SESSION;
const remember = (session: SessionInfo): SessionInfo => {
	sessionKey = session.key;
	return session;
};

export interface RequestOptions {
	readonly method?: 'GET' | 'POST' | 'DELETE';
	readonly body?: unknown;
	readonly signal?: AbortSignal | undefined;
	/** Asked again by a timer, not by the person. It does not keep the sign-in alive. */
	readonly isRepeat?: boolean | undefined;
}

export async function request<T>(path: string, { method = 'GET', body, signal, isRepeat = false }: RequestOptions = {}): Promise<T> {
	const response = await send(path, {
		method,
		signal: signal ?? null,
		headers: {
			'x-nifi-analyzer': sessionKey,
			...(isRepeat ? { 'x-repeat': '1' } : {}),
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
		},
		body: body === undefined ? null : JSON.stringify(body),
	});
	const text = await response.text();
	const data = parseJson(text);
	if (response.ok) return data as T;

	const failure = data as Partial<ApiError> | null;
	const error = new RequestError(
		failure?.error ?? `The server answered with an unexpected error (${response.status}).`, response.status, failure?.kind
	);
	if (error.isSignedOut) {
		sessionKey = NO_SESSION;
		signedOutListeners.forEach(listener => listener(error.message));
	}
	throw error;
}

export async function send(path: string, init: RequestInit): Promise<Response> {
	try {
		return await fetch(path, init);
	} catch (error) {
		if (error instanceof DOMException && error.name === 'AbortError') throw error;
		throw new RequestError('The server does not answer. Check that it is still running.', 0);
	}
}

function parseJson(text: string): unknown {
	try {
		return text ? JSON.parse(text) : null;
	} catch {
		return null;
	}
}

/** Signing in and out, which is the same for every page of this family. */
export const sessionApi = {
	session: () => request<SessionInfo>('/api/session').then(remember),
	signIn: (body: SignInRequest) => request<SessionInfo>('/api/session', { method: 'POST', body }).then(remember),
	signOut: async () => {
		await request<null>('/api/session', { method: 'DELETE' });
		sessionKey = NO_SESSION;
	},
} as const;

export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
