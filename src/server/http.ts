import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { TooManyAnalyses } from '../analysis/jobs.js';
import { SqlError } from '../analysis/sql.js';
import { describeError, NiFiError, type NiFiErrorKind } from '../nifi/errors.js';
import type { ApiError } from '../shared/api.js';
import type { ConnectionRegistry, SignedIn } from './connections.js';

/**
 * Other sites cannot add this header, so together with the cookie rules it stops forged requests.
 * Its value is the key of the session the page belongs to, or `1` when it does not say.
 */
export const REQUEST_HEADER = 'x-nifi-analyzer';
/** Set by the page on what it repeats by itself, which must not keep a forgotten sign-in alive. */
export const REPEAT_HEADER = 'x-repeat';
const ANY_SESSION = '1';

export class HttpError extends Error {
	constructor(readonly status: number, message: string, readonly kind?: ApiError['kind']) {
		super(message);
	}
}

const STATUS_BY_KIND: Readonly<Record<NiFiErrorKind, number>> = {
	credentials: 401,
	forbidden: 403,
	'not-found': 404,
	conflict: 409,
	'bad-request': 400,
	'rejected-host': 502,
	certificate: 502,
	unreachable: 502,
	'not-nifi': 502,
	server: 502,
	timeout: 504,
	cancelled: 499,
};

export interface SessionCookie {
	read(req: Request): string | undefined;
	set(req: Request, res: Response, sessionId: string): void;
	clear(res: Response): void;
}

/** Browsers share cookies between all ports of a host, so every app needs a name of its own. */
export function createSessionCookie(name: string): SessionCookie {
	return {
		read(req) {
			const pairs = (req.headers.cookie ?? '').split(';').map(pair => pair.trim().split('='));
			return pairs.find(([key]) => key === name)?.[1];
		},
		set: (req, res, sessionId) => void res.cookie(name, sessionId, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' }),
		clear: res => void res.clearCookie(name, { path: '/' }),
	};
}

export type Signed = (req: Request, options?: { readonly isUse?: boolean }) => SignedIn;

export function createSessionLookup(connections: ConnectionRegistry, cookie: SessionCookie): Signed {
	return (req, options) => {
		const connection = connections.session(cookie.read(req), options ?? { isUse: req.header(REPEAT_HEADER) !== '1' });
		if (!connection) throw new HttpError(401, 'Please sign in again.', 'signed-out');
		if (!isForSession(req, connection.key)) {
			throw new HttpError(401, 'This browser has signed in again in another tab. Reload the page to continue there.', 'signed-out');
		}
		return connection;
	};
}

/** The cookie belongs to the whole browser, so an older tab may be about another sign-in. */
export function isForSession(req: Request, key: string): boolean {
	const given = req.header(REQUEST_HEADER) ?? ANY_SESSION;
	return given === ANY_SESSION || given === key;
}

export const requireOwnHeader: RequestHandler = (req, _res, next) => {
	if (req.method !== 'GET' && req.method !== 'HEAD' && !req.header(REQUEST_HEADER)) {
		throw new HttpError(403, `The header ${REQUEST_HEADER} is missing.`, 'invalid');
	}
	next();
};

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
	const result = schema.safeParse(value);
	if (result.success) return result.data;
	const [issue] = result.error.issues;
	throw new HttpError(400, issue ? describeIssue(issue) : 'Invalid request.', 'invalid');
}

/** Messages written for this app stand on their own. The ones of Zod need the name of the field. */
function describeIssue({ path, message }: z.core.$ZodIssue): string {
	return message.endsWith('.') ? message : `${path.join('.') || 'Request'}: ${message}`;
}

export function param(req: Request, name: string): string {
	const value = req.params[name];
	if (typeof value !== 'string') throw new HttpError(400, `${name} is missing.`, 'invalid');
	return value;
}

/** Aborts work for a request whose browser has gone away. */
export function abortWithClient(res: Response): AbortSignal {
	const controller = new AbortController();
	res.on('close', () => {
		if (!res.writableFinished) controller.abort();
	});
	return controller.signal;
}

// Express recognises an error handler by its four parameters.
export const handleError: ErrorRequestHandler = (error: unknown, req, res, next) => {
	if (res.headersSent) return next(error);
	const { status, body } = toApiError(error);
	if (status >= 500 && !(error instanceof NiFiError)) console.error(`${req.method} ${req.path} failed:`, error);
	res.status(status).json(body);
};

function toApiError(error: unknown): { readonly status: number; readonly body: ApiError } {
	if (error instanceof HttpError) return { status: error.status, body: { error: error.message, ...(error.kind && { kind: error.kind }) } };
	if (error instanceof NiFiError) return { status: STATUS_BY_KIND[error.kind], body: { error: error.message, kind: error.kind } };
	if (error instanceof SqlError) return { status: 400, body: { error: error.message, kind: 'invalid' } };
	if (error instanceof TooManyAnalyses) return { status: 429, body: { error: error.message, kind: 'busy' } };
	// Errors of Express itself, such as malformed JSON, carry a status and a safe message.
	const status = (error as { status?: unknown } | null)?.status;
	if (typeof status === 'number' && status >= 400 && status < 500) return { status, body: { error: describeError(error), kind: 'invalid' } };
	return { status: 500, body: { error: 'Something went wrong. The server log has the details.' } };
}
