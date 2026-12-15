import { describe, expect, it } from 'vitest';
import { durationTicksFor, nearestIndex, thin, ticksFor } from '../src/charts/scale.js';

describe('the steps of an axis', () => {
	it.each([[100, [0, 50, 100]], [7, [0, 5, 10]], [0.3, [0, 0.1, 0.2, 0.3]], [1234, [0, 500, 1000, 1500]]])('are round and cover %d', (max, expected) => {
		expect(ticksFor(max)).toEqual(expected);
	});

	it.each([0, -5, Number.NaN])('are only zero for %d', max => expect(ticksFor(max)).toEqual([0]));

	it('of a duration fit a clock', () => {
		const minute = 60_000;
		expect(durationTicksFor(12 * minute)).toEqual([0, 5, 10, 15].map(n => n * minute));
		expect(durationTicksFor(400)).toEqual([0, 200, 400]);
		expect(durationTicksFor(9 * 86_400_000)).toEqual([0, 5, 10].map(n => n * 86_400_000));
	});

	it('always reach the highest value with few lines', () => {
		for (let max = 0.001; max < 1e12; max *= 3.7) {
			for (const ticks of [ticksFor(max), durationTicksFor(max)]) {
				expect(ticks.at(-1)).toBeGreaterThanOrEqual(max * 0.999999);
				expect(ticks.length).toBeLessThanOrEqual(5);
			}
		}
	});
});

describe('many points', () => {
	it('are thinned out without losing the peak', () => {
		const points = Array.from({ length: 1000 }, (_, i) => (i === 613 ? 99 : 1));
		const thinned = thin(points, 100, value => value);
		expect(thinned).toHaveLength(100);
		expect(thinned).toContain(99);
		expect(thin([1, 2], 100, value => value)).toEqual([1, 2]);
	});

	it('are found by the nearest position', () => {
		expect(nearestIndex([0, 10, 20], 14)).toBe(1);
		expect(nearestIndex([0, 10, 20], 999)).toBe(2);
	});
});
