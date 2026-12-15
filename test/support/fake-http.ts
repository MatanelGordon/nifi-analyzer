/** What a handler of the fake NiFi answers. Thrown, it ends the request early like an exception in NiFi does. */
export class HttpReply extends Error {
	constructor(readonly status: number, readonly body: unknown, readonly headers: Readonly<Record<string, string | string[]>> = {}) {
		super(typeof body === 'string' ? body : `HTTP ${status}`);
	}
}

export const json = (body: unknown, status = 200): HttpReply => new HttpReply(status, body);

export interface FakeRequest {
	readonly method: string;
	/** Without the `/nifi-api` in front. */
	readonly path: string;
	readonly query: Readonly<Record<string, string>>;
	readonly headers: Readonly<Record<string, string | string[] | undefined>>;
	readonly body: unknown;
}

/** Makes NiFi misbehave for the requests that match. */
export interface Fault {
	readonly method?: string;
	readonly path: RegExp;
	/** How often to misbehave before answering normally again. Always, when left out. */
	readonly times?: number;
	readonly status?: number;
	readonly body?: unknown;
	readonly contentType?: string;
	readonly headers?: Readonly<Record<string, string | string[]>>;
	/** Cuts the connection without an answer. */
	readonly reset?: boolean;
	/** Waits before answering. Alone it only makes the normal answer slow. */
	readonly delayMs?: number;
}

/** Reads a nested value of a request body without trusting its shape. */
export function at(body: unknown, ...path: readonly string[]): unknown {
	return path.reduce<unknown>((value, key) => typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined, body);
}

export function textAt(body: unknown, ...path: readonly string[]): string | undefined {
	const value = at(body, ...path);
	return typeof value === 'string' ? value : undefined;
}
