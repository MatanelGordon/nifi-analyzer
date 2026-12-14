import { describe, expect, it } from 'vitest';
import { formatRequestTime, parseEventTime } from '../../src/nifi/time.js';

const HOUR_MS = 3_600_000;

describe('event times as NiFi prints them', () => {
	it.each([
		['UTC', 0],
		['IST', 2 * HOUR_MS],
		['IST', 5.5 * HOUR_MS],
		['CET', HOUR_MS],
		['EST', -5 * HOUR_MS],
	])('a time in %s with an offset of %i ms is turned into the right instant', (zone, offsetMs) => {
		const instant = Date.UTC(2026, 11, 14, 19, 55, 14, 738);
		const local = new Date(instant + offsetMs).toISOString();
		const printed = `${local.slice(5, 7)}/${local.slice(8, 10)}/${local.slice(0, 4)} ${local.slice(11, 23)} ${zone}`;
		expect(parseEventTime(printed, offsetMs)).toBe(instant);
	});

	it('works across midnight and new year', () => {
		expect(parseEventTime('01/01/2027 01:30:00.000 IST', 2 * HOUR_MS)).toBe(Date.UTC(2026, 11, 31, 23, 30));
	});

	it('accepts a time without milliseconds', () => {
		expect(parseEventTime('12/14/2026 19:55:14 UTC', 0)).toBe(Date.UTC(2026, 11, 14, 19, 55, 14));
	});

	it.each([undefined, '', 'yesterday', '2026-12-14T19:55:14Z'])('gives null for %s instead of an invalid number', value => {
		expect(parseEventTime(value, 0)).toBeNull();
	});
});

describe('times sent to NiFi', () => {
	it('are always in GMT, so the server cannot misread them', () => {
		expect(formatRequestTime(Date.UTC(2026, 0, 5, 3, 4, 5, 678))).toBe('01/05/2026 03:04:05 GMT');
	});

	it('can be read back', () => {
		const instant = Date.UTC(2026, 5, 30, 23, 59, 59);
		expect(parseEventTime(formatRequestTime(instant), 0)).toBe(instant);
	});
});
