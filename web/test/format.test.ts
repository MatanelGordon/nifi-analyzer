import { expect, it } from 'vitest';
import { ago, asSentence, bytes, count, dateTime, duration, percent, plural, timesBetween } from '../src/format.js';

it.each([[0, '0'], [1234, '1,234'], [99_999, '99,999'], [2_310_000, '2.3M']])('counts: %d is %s', (value, text) => expect(count(value)).toBe(text));

it.each([[0, '0 bytes'], [1023, '1023 bytes'], [1024, '1.0 KB'], [1_300_000, '1.2 MB'], [250 * 1024 ** 3, '250 GB'], [3 * 1024 ** 6, '3072 PB']])('sizes: %d is %s', (value, text) =>
	expect(bytes(value)).toBe(text));

it.each([[0, '0 ms'], [0.4, '< 1 ms'], [2.25, '2.3 ms'], [640, '640 ms'], [1000, '1 s'], [61_000, '1 min'], [5_400_000, '1.5 h'], [4 * 86_400_000, '4 days']])('durations: %d ms is %s', (value, text) =>
	expect(duration(value)).toBe(text));

it('messages end with one full stop', () =>
	expect(['socket hang up', 'Done.', 'Why? '].map(asSentence)).toEqual(['socket hang up.', 'Done.', 'Why?']));

it('shares, words and times are short', () => {
	expect([0, 0.004, 0.5, 1].map(percent)).toEqual(['0%', '< 1%', '50%', '100%']);
	expect([plural(1, 'processor'), plural(2, 'processor'), plural(0, 'query', 'queries')]).toEqual(['1 processor', '2 processors', '0 queries']);
	const now = new Date(2026, 11, 14, 22, 5).getTime();
	expect(dateTime(now - 60_000, now)).toBe('Today 22:04');
	expect(dateTime(now - 86_400_000, now)).toBe('13 Dec, 22:05');
	expect([ago(now, now), ago(now - 120_000, now)]).toEqual(['just now', '2 min ago']);
});

it('the times of a period carry the day when it runs over midnight', () => {
	const [evening, night] = [new Date(2026, 11, 13, 22, 55).getTime(), new Date(2026, 11, 14, 22, 50).getTime()];
	expect([evening, night].map(timesBetween(evening, night))).toEqual(['13 Dec, 22:55', '14 Dec, 22:50']);
	expect(timesBetween(evening, evening + 60_000)(evening)).toBe('22:55');
});
