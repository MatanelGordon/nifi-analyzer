import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SqlError } from '../../src/analysis/sql.js';
import { NiFiError, type NiFiErrorKind } from '../../src/nifi/errors.js';
import type { ConnectionRegistry, SignedIn } from '../../src/server/connections.js';
import { abortWithClient, handleError, HttpError, createSessionCookie, createSessionLookup, param, parse } from '../../src/server/http.js';

/** What the browser gets for an error. */
function answerTo(error: unknown): { readonly status: number; readonly body: unknown } {
	let reply = { status: 0, body: null as unknown };
	const response = {
		headersSent: false,
		status(status: number) { reply = { ...reply, status }; return response; },
		json(body: unknown) { reply = { ...reply, body }; return response; },
	};
	handleError(error, { method: 'GET', path: '/x' } as Request, response as unknown as Response, () => undefined);
	return reply;
}

describe('an error on the way to the browser', () => {
	it.each<[NiFiErrorKind, number]>([
		['credentials', 401], ['forbidden', 403], ['not-found', 404], ['conflict', 409], ['bad-request', 400], ['rejected-host', 502],
		['certificate', 502], ['unreachable', 502], ['not-nifi', 502], ['server', 502], ['timeout', 504], ['cancelled', 499],
	])('of NiFi (%s) becomes status %i and keeps its kind', (kind, status) => {
		expect(answerTo(new NiFiError(kind, 'Because.'))).toEqual({ status, body: { error: 'Because.', kind } });
	});

	it('of a query or a malformed request says what is wrong', () => {
		expect(answerTo(new SqlError('no such table: x'))).toEqual({ status: 400, body: { error: 'no such table: x', kind: 'invalid' } });
		expect(answerTo(new HttpError(404, 'Gone.'))).toEqual({ status: 404, body: { error: 'Gone.' } });
		expect(answerTo(Object.assign(new Error('request entity too large'), { status: 413 }))).toEqual({ status: 413, body: { error: 'request entity too large', kind: 'invalid' } });
	});

	it('that nobody expected reveals nothing, and is logged', () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		for (const error of [new Error('secret detail at /srv/app'), 'just text', null, Object.assign(new Error('secret'), { status: 503 })]) {
			expect(answerTo(error)).toEqual({ status: 500, body: { error: 'Something went wrong. The server log has the details.' } });
		}
		expect(log).toHaveBeenCalledTimes(4);
		log.mockRestore();
	});

	it('after the answer has begun is left to Express', () => {
		const next = vi.fn();
		const error = new Error('too late');
		handleError(error, {} as Request, { headersSent: true } as Response, next);
		expect(next).toHaveBeenCalledWith(error);
	});
});

describe('reading a request', () => {
	const cookies = (cookie?: string): string | undefined => createSessionCookie('nifi_analyzer_session').read({ headers: { cookie } } as Request);

	it('finds the session among other cookies', () => {
		expect(cookies('theme=dark; nifi_analyzer_session=abc-_1; other=x=y')).toBe('abc-_1');
		expect(cookies('xnifi_analyzer_session=abc')).toBeUndefined();
		expect(cookies()).toBeUndefined();
	});

	it('names the field that is wrong', () => {
		const schema = z.object({ a: z.object({ b: z.number() }) });
		expect(parse(schema, { a: { b: 1 } })).toEqual({ a: { b: 1 } });
		expect(() => parse(schema, { a: { b: 'x' } })).toThrow(/^a\.b: /);
		expect(() => parse(schema, undefined)).toThrow(/^Request: /);
		expect(() => param({ params: {} } as Request, 'id')).toThrow('id is missing.');
	});

	it('counts what the person asks as activity, and not what the page repeats by itself', () => {
		const asked: unknown[] = [];
		const connections = { session: (_id: unknown, options: unknown) => { asked.push(options); return { key: 'k' } as SignedIn; } } as unknown as ConnectionRegistry;
		const signed = createSessionLookup(connections, createSessionCookie('s'));
		const requestWith = (headers: Record<string, string>) => ({ headers, header: (name: string) => headers[name] }) as unknown as Request;
		signed(requestWith({ 'x-nifi-analyzer': 'k' }));
		signed(requestWith({ 'x-nifi-analyzer': 'k', 'x-repeat': '1' }));
		signed(requestWith({ 'x-repeat': '1' }), { isUse: true });
		expect(asked).toEqual([{ isUse: true }, { isUse: false }, { isUse: true }]);
	});

	it('stops working for a browser that has gone away, not for one that got its answer', () => {
		const response = (writableFinished: boolean) => Object.assign(new EventEmitter(), { writableFinished });
		const [left, served] = [response(false), response(true)];
		const signals = [left, served].map(it => abortWithClient(it as unknown as Response));
		for (const it of [left, served]) it.emit('close');
		expect(signals.map(signal => signal.aborted)).toEqual([true, false]);
	});
});
