import type { AxiosError } from 'axios';

export type NiFiErrorKind =
	| 'credentials'
	| 'forbidden'
	| 'not-found'
	| 'conflict'
	| 'rejected-host'
	| 'certificate'
	| 'unreachable'
	| 'timeout'
	| 'not-nifi'
	| 'bad-request'
	| 'server'
	| 'cancelled';

/** An error whose message can be shown to a person as it is. */
export class NiFiError extends Error {
	override readonly name = 'NiFiError';
	readonly retryAfterMs: number | undefined;

	constructor(
		readonly kind: NiFiErrorKind,
		message: string,
		readonly status?: number,
		options?: ErrorOptions & { readonly retryAfterMs?: number }
	) {
		super(message, options);
		this.retryAfterMs = options?.retryAfterMs;
	}
}

export function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

const CERTIFICATE_CODES = new Set([
	'DEPTH_ZERO_SELF_SIGNED_CERT',
	'SELF_SIGNED_CERT_IN_CHAIN',
	'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
	'UNABLE_TO_GET_ISSUER_CERT',
	'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
	'CERT_HAS_EXPIRED',
	'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** Failures worth retrying for a read: NiFi or a proxy in front of it is briefly unavailable. */
const TRANSIENT_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_KINDS = new Set<NiFiErrorKind>(['unreachable', 'timeout', 'server']);

export function isTransient(error: unknown): boolean {
	if (!(error instanceof NiFiError)) return false;
	return TRANSIENT_KINDS.has(error.kind) || (error.status !== undefined && TRANSIENT_STATUSES.has(error.status));
}

export function fromNetworkError(error: AxiosError, host: string): NiFiError {
	const code = error.code ?? '';
	const options = { cause: error };

	if (code === 'ERR_CANCELED') return new NiFiError('cancelled', 'Cancelled', undefined, options);
	if (CERTIFICATE_CODES.has(code)) {
		return new NiFiError(
			'certificate',
			`The certificate of ${host} could not be verified (${code}). If you trust this server, switch off the certificate check, or provide your CA file with NIFI_CA_FILE.`,
			undefined,
			options
		);
	}
	if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') return tooSlow(host, error);
	if (/^maxContentLength/.test(error.message)) {
		return new NiFiError('not-nifi', `${host} answered with far more data than NiFi does. Check the address.`, undefined, options);
	}
	if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
		return new NiFiError(
			'unreachable',
			`The host name in ${host} could not be resolved. Inside Docker, "localhost" is the container itself: use the server's real name or IP address.`,
			undefined,
			options
		);
	}
	if (code === 'ECONNREFUSED') {
		return new NiFiError(
			'unreachable',
			`${host} refused the connection. Check the port.${/^(localhost|127\.)/.test(host) ? ' In a container, this is the container itself unless LOCALHOST_ADDRESS says otherwise. The real name of the server always works.' : ''}`,
			undefined,
			options
		);
	}
	if (code === 'EPROTO' || /wrong version number|SSL routines/i.test(error.message)) {
		return new NiFiError('unreachable', `${host} does not speak HTTPS on this port. Try http:// instead.`, undefined, options);
	}
	return new NiFiError('unreachable', `Could not reach ${host}: ${error.message}`, undefined, options);
}

export function tooSlow(host: string, cause: unknown): NiFiError {
	return new NiFiError('timeout', `${host} did not answer in time.`, undefined, { cause });
}

export function notNiFi(host: string, status?: number): NiFiError {
	return new NiFiError('not-nifi', `${host} answered, but not like a NiFi API. Check the address, or whether a login page sits in front of NiFi.`, status);
}

/** Not followed, because the password would go there too. */
export function redirected(host: string, location: unknown): NiFiError {
	const target = typeof location === 'string' && URL.canParse(location) ? new URL(location) : null;
	if (!target || target.host === host) return notNiFi(host);
	return new NiFiError('not-nifi', `${host} sends visitors on to ${target.origin}. If that is your NiFi, enter that address instead.`);
}

/** Codes of failures that happen before anything has been sent. */
const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EPROTO', ...CERTIFICATE_CODES]);
const GATEWAY_STATUSES = new Set([502, 504]);

/** Whether NiFi may have carried out a request although this failure came back. */
export function mayHaveHappened(error: unknown): boolean {
	if (!(error instanceof NiFiError)) return false;
	if (error.status !== undefined) return GATEWAY_STATUSES.has(error.status);
	const code = (error.cause as { code?: unknown } | undefined)?.code;
	return (error.kind === 'timeout' || error.kind === 'unreachable') && !(typeof code === 'string' && NOT_SENT_CODES.has(code));
}

export function fromResponse(status: number, body: unknown, host: string, options?: ErrorOptions & { readonly retryAfterMs?: number }): NiFiError {
	const text = extractMessage(body);

	if (isRejectedHost(body)) return rejectedHost(host, status);
	if (status === 401) return new NiFiError('credentials', text || 'NiFi did not accept the login.', status, options);
	if (status === 403) return new NiFiError('forbidden', text || 'Your NiFi user is not allowed to do this.', status, options);
	if (status === 404) return new NiFiError('not-found', text || 'NiFi could not find this component.', status, options);
	if (status === 409) return new NiFiError('conflict', text || 'NiFi rejected this because of the current state of the flow.', status, options);
	if (status >= 500) return new NiFiError('server', text || `NiFi failed with status ${status}.`, status, options);
	return new NiFiError('bad-request', text || `NiFi answered with status ${status}.`, status, options);
}

export function rejectedHost(host: string, status?: number): NiFiError {
	return new NiFiError(
		'rejected-host',
		`NiFi refuses requests addressed to ${host}. Use the exact host name you use in the browser, or add it to nifi.web.proxy.host in nifi.properties.`,
		status
	);
}

export function isRejectedHost(body: unknown): boolean {
	return /invalid host header|Invalid SNI/i.test(rawText(body));
}

/** NiFi 1 answers errors as text or a page, NiFi 2 also as `{ "message": … }`. */
function rawText(body: unknown): string {
	if (typeof body === 'string') return body;
	const message = typeof body === 'object' && body !== null && 'message' in body ? body.message : undefined;
	return typeof message === 'string' ? message : '';
}

function extractMessage(body: unknown): string {
	const text = rawText(body).trim();
	if (!text) return '';
	if (!looksLikeHtml(text)) return text.slice(0, 1000);
	// Error pages from proxies and Jetty: the title is the only useful part.
	return /<title>([^<]*)<\/title>/i.exec(text)?.[1]?.trim() ?? '';
}

export function looksLikeHtml(body: unknown): boolean {
	return typeof body === 'string' && /^\s*<(!doctype|html|h1|head|body)/i.test(body);
}
