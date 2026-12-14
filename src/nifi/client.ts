import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import axios, { AxiosError, type AxiosInstance, type AxiosResponse } from 'axios';
import { fromNetworkError, fromResponse, isRejectedHost, isTransient, looksLikeHtml, NiFiError, rejectedHost } from './errors.js';
import { createLimiter } from './limiter.js';
import { normalizeNiFiUrl } from './url.js';

export interface NiFiClientOptions {
	readonly url: string;
	/** Empty for an unsecured NiFi. */
	readonly username?: string | undefined;
	readonly password?: string | undefined;
	/** Off by default: most NiFi servers inside a company use a self-signed certificate. */
	readonly verifyTls?: boolean | undefined;
	readonly caFile?: string | undefined;
	readonly timeoutMs?: number | undefined;
	readonly maxConcurrentRequests?: number | undefined;
	/** Waits between attempts of a failed read. Its length is the number of retries. */
	readonly retryDelaysMs?: readonly number[] | undefined;
}

export type Query = Readonly<Record<string, string | number | boolean | undefined>>;

export interface RequestOptions {
	readonly query?: Query;
	readonly signal?: AbortSignal | undefined;
	readonly timeoutMs?: number;
	/** Whether to try again when NiFi is briefly unavailable. Without it, only reads are repeated. */
	readonly retry?: boolean;
}

export interface NiFiClient {
	/** Base address, without `/nifi` or `/nifi-api`. */
	readonly url: string;
	readonly username: string;
	/** Logs in now instead of on the first request, to report a wrong password early. */
	login(): Promise<void>;
	get<T>(path: string, options?: RequestOptions): Promise<T>;
	post<T>(path: string, body: unknown, options?: RequestOptions): Promise<T>;
	put<T>(path: string, body: unknown, options?: RequestOptions): Promise<T>;
	delete<T>(path: string, options?: RequestOptions): Promise<T>;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
type Auth = { readonly kind: 'token'; readonly token: string; readonly expiresAt: number } | { readonly kind: 'none' };

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_CONCURRENCY = 8;
const DEFAULT_RETRY_DELAYS_MS = [500, 1500, 4000];
/** Used when the token does not say when it expires. */
const FALLBACK_TOKEN_LIFETIME_MS = 60 * 60_000;
const RENEW_BEFORE_EXPIRY_MS = 60_000;
const MAX_RETRY_AFTER_MS = 30_000;
/** Many logins with a password that stopped working would lock the account in the company directory. */
export const REFUSED_LOGIN_PAUSE_MS = 10 * 60_000;

/** Kept outside the client, so that the password can never end up in an answer or a log by accident. */
const optionsByClient = new WeakMap<NiFiClient, NiFiClientOptions>();

/** What it takes to open the same connection in another thread. Contains the password. */
export function connectionOptions(client: NiFiClient): NiFiClientOptions {
	const options = optionsByClient.get(client);
	if (!options) throw new Error('This client was not made by createNiFiClient.');
	return options;
}

export function createNiFiClient(options: NiFiClientOptions): NiFiClient {
	const url = normalizeNiFiUrl(options.url);
	const host = new URL(url).host;
	const username = options.username?.trim() ?? '';
	const password = options.password ?? '';
	const retryDelays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
	const transport = createTransport(url, options);
	const limit = createLimiter(options.maxConcurrentRequests ?? DEFAULT_CONCURRENCY);

	let auth: Promise<Auth> | null = null;
	let refused: { readonly error: NiFiError; readonly until: number } | null = null;
	// Keeps a load balancer sending us to the node that issued the token.
	let stickyCookies: Readonly<Record<string, string>> = {};

	async function send<T>(method: Method, path: string, body: unknown, request: RequestOptions, headers: Record<string, string>): Promise<AxiosResponse<T>> {
		try {
			const response = await transport.request<T>({
				method,
				url: path,
				data: body,
				headers: { ...cookieHeader(stickyCookies), ...headers },
				...(request.query && { params: request.query }),
				...(request.signal && { signal: request.signal }),
				...(request.timeoutMs && { timeout: request.timeoutMs }),
			});
			stickyCookies = { ...stickyCookies, ...readStickyCookies(response) };
			return response;
		} catch (error) {
			throw error instanceof AxiosError ? fromNetworkError(error, host) : error;
		}
	}

	async function authenticate(): Promise<Auth> {
		if (!username) return { kind: 'none' };
		const form = new URLSearchParams({ username, password }).toString();
		const response = await send<string>('POST', '/access/token', form, {}, { 'Content-Type': 'application/x-www-form-urlencoded' });

		// An unsecured NiFi has no login and says so with a conflict.
		if (response.status === 409 && url.startsWith('http:')) return { kind: 'none' };
		if (response.status === 400 && !looksLikeHtml(response.data) && !isRejectedHost(response.data)) {
			throw new NiFiError('credentials', 'NiFi did not accept this username and password.', 400);
		}
		if (response.status === 409) {
			throw new NiFiError('credentials', 'This NiFi is not set up for username and password login.', 409);
		}
		// Some other program answers at this address.
		if (response.status === 404) throw notNiFi(host, 404);
		const token = unwrap(response, host);
		if (typeof token !== 'string' || token.split('.').length !== 3) throw notNiFi(host);
		return { kind: 'token', token, expiresAt: tokenExpiry(token) };
	}

	/** Shares one login between parallel requests and renews it shortly before it expires. */
	async function currentAuth(): Promise<Auth> {
		const pending = auth;
		if (pending) {
			const known = await pending;
			if (known.kind === 'none' || known.expiresAt - RENEW_BEFORE_EXPIRY_MS > Date.now()) return known;
			if (auth === pending) auth = null;
		}
		if (refused && Date.now() < refused.until) throw refused.error;
		const attempt = auth ?? authenticate();
		auth = attempt;
		attempt.catch((error: unknown) => {
			if (auth === attempt) auth = null;
			if (error instanceof NiFiError && error.kind === 'credentials') refused = { error, until: Date.now() + REFUSED_LOGIN_PAUSE_MS };
		});
		return attempt;
	}

	async function attempt<T>(method: Method, path: string, body: unknown, request: RequestOptions): Promise<T> {
		const sentWith = await currentAuth();
		const response = await send<T>(method, path, body, request, authHeader(sentWith));
		if (response.status !== 401 || sentWith.kind === 'none') return unwrap(response, host);

		// The token was revoked, or another cluster node answered. NiFi did nothing, so
		// one new login and one more try is safe even for a change.
		const latest = auth ? await auth : null;
		if (latest === sentWith) auth = null;
		return unwrap(await send<T>(method, path, body, request, authHeader(await currentAuth())), host);
	}

	async function request<T>(method: Method, path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
		// A change is not repeated by itself: it may have happened even when its answer was lost.
		const delays = options.retry ?? method === 'GET' ? retryDelays : [];
		for (let tries = 0; ; tries++) {
			try {
				return await limit(() => attempt<T>(method, path, body, options));
			} catch (error) {
				const delay = delays[tries];
				if (delay === undefined || !isTransient(error) || options.signal?.aborted) throw error;
				await sleep(Math.min(delay, MAX_RETRY_AFTER_MS), options.signal);
			}
		}
	}

	const client: NiFiClient = {
		url,
		username,
		login: async () => void (await currentAuth()),
		get: (path, options) => request('GET', path, undefined, options),
		post: (path, body, options) => request('POST', path, body, options),
		put: (path, body, options) => request('PUT', path, body, options),
		delete: (path, options) => request('DELETE', path, undefined, options),
	};
	optionsByClient.set(client, options);
	return client;
}

function createTransport(url: string, options: NiFiClientOptions): AxiosInstance {
	const verify = options.verifyTls ?? Boolean(options.caFile);
	return axios.create({
		baseURL: `${url}/nifi-api`,
		timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
		httpAgent: new http.Agent({ keepAlive: true }),
		httpsAgent: new https.Agent({
			keepAlive: true,
			rejectUnauthorized: verify,
			...(options.caFile && { ca: readFileSync(options.caFile) }),
		}),
		validateStatus: () => true,
		maxBodyLength: Infinity,
		maxContentLength: Infinity,
	});
}

function unwrap<T>(response: AxiosResponse<T>, host: string): T {
	const { status, data } = response;
	if (status < 200 || status >= 300) throw fromResponse(status, data, host);
	// NiFi 1.x reports a rejected host name as an HTML page with status 200, and a
	// single sign-on proxy answers with its login page.
	if (looksLikeHtml(data)) {
		throw isRejectedHost(data) ? rejectedHost(host, status) : notNiFi(host);
	}
	return data;
}

export function notNiFi(host: string, status?: number): NiFiError {
	return new NiFiError('not-nifi', `${host} answered, but not like a NiFi API. Check the address, or whether a login page sits in front of NiFi.`, status);
}

function authHeader(auth: Auth): Record<string, string> {
	return auth.kind === 'token' ? { Authorization: `Bearer ${auth.token}` } : {};
}

function tokenExpiry(token: string): number {
	try {
		const payload: unknown = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
		const exp = (payload as { exp?: unknown }).exp;
		if (typeof exp === 'number') return exp * 1000;
	} catch {
		// Not a readable token: fall through to the assumed lifetime.
	}
	return Date.now() + FALLBACK_TOKEN_LIFETIME_MS;
}

/**
 * NiFi's own `__Secure-` cookies are left out on purpose: sending them back switches
 * on its cross-site protection, which then rejects every change.
 */
function readStickyCookies(response: AxiosResponse): Record<string, string> {
	const header = response.headers['set-cookie'] ?? [];
	const pairs = header
		.map(line => /^([^=;\s]+)=([^;]*)/.exec(line))
		.filter(match => match !== null)
		.filter(([, name = '']) => !name.startsWith('__Secure-') && !name.startsWith('__Host-'));
	return Object.fromEntries(pairs.map(([, name = '', value = '']) => [name, value]));
}

function cookieHeader(cookies: Readonly<Record<string, string>>): Record<string, string> {
	const pairs = Object.entries(cookies).map(([name, value]) => `${name}=${value}`);
	return pairs.length > 0 ? { Cookie: pairs.join('; ') } : {};
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(new NiFiError('cancelled', 'Cancelled'));
		const onAbort = (): void => {
			clearTimeout(timer);
			reject(new NiFiError('cancelled', 'Cancelled'));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		signal?.addEventListener('abort', onAbort, { once: true });
	});
}
