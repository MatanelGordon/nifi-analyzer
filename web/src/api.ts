import type {
	AnalysisDetails, AnalysisInfo, AnalysisReport, AnalysisRequest, ApiError, AppInfo, ChangeRequest, GroupFlow, LiveStatus,
	McpTokenInfo, NewMcpToken, QueryHelp, SearchHit, SessionInfo, SignInRequest, SqlResult, StatusPoint,
} from '../../src/shared/api.js';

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

interface Options { readonly method?: 'GET' | 'POST' | 'DELETE'; readonly body?: unknown; readonly signal?: AbortSignal | undefined }

async function request<T>(path: string, { method = 'GET', body, signal }: Options = {}): Promise<T> {
	const response = await send(path, {
		method,
		signal: signal ?? null,
		headers: { 'x-nifi-analyzer': sessionKey, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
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

async function send(path: string, init: RequestInit): Promise<Response> {
	try {
		return await fetch(path, init);
	} catch (error) {
		if (error instanceof DOMException && error.name === 'AbortError') throw error;
		throw new RequestError('NiFi Analyzer does not answer. Check that its server is still running.', 0);
	}
}

function parseJson(text: string): unknown {
	try {
		return text ? JSON.parse(text) : null;
	} catch {
		return null;
	}
}

const id = encodeURIComponent;

export const api = {
	app: () => request<AppInfo>('/api/app'),
	session: () => request<SessionInfo>('/api/session').then(remember),
	signIn: (body: SignInRequest) => request<SessionInfo>('/api/session', { method: 'POST', body }).then(remember),
	signOut: async () => {
		await request<null>('/api/session', { method: 'DELETE' });
		sessionKey = NO_SESSION;
	},

	status: (signal?: AbortSignal) => request<LiveStatus>('/api/status', { signal }),
	group: (groupId: string, signal?: AbortSignal) => request<GroupFlow>(`/api/groups/${id(groupId)}`, { signal }),
	history: (processorId: string, signal?: AbortSignal) => request<StatusPoint[]>(`/api/processors/${id(processorId)}/history`, { signal }),
	search: (text: string, signal?: AbortSignal) => request<SearchHit[]>(`/api/search?q=${id(text)}`, { signal }),

	analyses: (signal?: AbortSignal) => request<AnalysisInfo[]>('/api/analyses', { signal }),
	startAnalysis: (body: AnalysisRequest) => request<AnalysisInfo>('/api/analyses', { method: 'POST', body }),
	analysis: (analysisId: string, after: number, signal?: AbortSignal) =>
		request<AnalysisDetails>(`/api/analyses/${id(analysisId)}?after=${after}`, { signal }),
	cancelAnalysis: (analysisId: string) => request<null>(`/api/analyses/${id(analysisId)}/cancel`, { method: 'POST' }),
	removeAnalysis: (analysisId: string) => request<null>(`/api/analyses/${id(analysisId)}`, { method: 'DELETE' }),
	report: (analysisId: string, signal?: AbortSignal) => request<AnalysisReport>(`/api/analyses/${id(analysisId)}/report`, { signal }),
	queryHelp: (analysisId: string, signal?: AbortSignal) => request<QueryHelp>(`/api/analyses/${id(analysisId)}/query-help`, { signal }),
	query: (analysisId: string, sql: string, signal?: AbortSignal) =>
		request<SqlResult>(`/api/analyses/${id(analysisId)}/query`, { method: 'POST', body: { sql }, signal }),
	downloadUrl: (analysisId: string) => `/api/analyses/${id(analysisId)}/download`,

	changes: (signal?: AbortSignal) => request<ChangeRequest[]>('/api/changes', { signal }),
	decide: (changeId: string, decision: 'approve' | 'reject') =>
		request<ChangeRequest>(`/api/changes/${id(changeId)}`, { method: 'POST', body: { decision } }),

	mcpToken: (signal?: AbortSignal) => request<McpTokenInfo>('/api/mcp-token', { signal }),
	createMcpToken: () => request<NewMcpToken>('/api/mcp-token', { method: 'POST' }),
	revokeMcpToken: () => request<null>('/api/mcp-token', { method: 'DELETE' }),

	schemaText: async () => (await send('/llm.md', {})).text(),
} as const;

export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
