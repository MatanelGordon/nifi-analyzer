import type { Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../../src/server/http.js';
import { rateLimit } from '../../src/server/rate-limit.js';

const WINDOW_MS = 60_000;

/** Tells whether a request from this address gets through, or how many seconds it has to wait. */
function gate(max: number): (ip: string) => 'ok' | number {
	const limit = rateLimit(max, WINDOW_MS);
	return ip => {
		const headers = new Map<string, number>();
		let passed = false;
		try {
			limit({ ip } as Request, { setHeader: (name: string, value: number) => headers.set(name, value) } as unknown as Response, () => { passed = true; });
		} catch (error) {
			expect(error).toBeInstanceOf(HttpError);
			expect(error).toMatchObject({ status: 429, kind: 'busy' });
		}
		return passed ? 'ok' : headers.get('Retry-After') ?? 0;
	};
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('the limit on attempts', () => {
	it('lets some through and then says how long to wait', () => {
		const attempt = gate(2);
		expect([attempt('a'), attempt('a'), attempt('a')]).toEqual(['ok', 'ok', 60]);
		vi.advanceTimersByTime(20_500);
		expect(attempt('a')).toBe(40);
	});

	it('is lifted after the window, even if attempts went on meanwhile', () => {
		const attempt = gate(1);
		expect([attempt('a'), attempt('a')]).toEqual(['ok', 60]);
		vi.advanceTimersByTime(WINDOW_MS);
		expect(attempt('a')).toBe('ok');
	});

	it('counts every address on its own, also when there are very many', () => {
		const attempt = gate(1);
		for (let i = 0; i < 10_050; i++) expect(attempt(`ip-${i}`)).toBe('ok');
		vi.advanceTimersByTime(WINDOW_MS);
		expect(attempt('ip-0')).toBe('ok');
		expect(attempt('ip-0')).toBe(60);
	});
});
