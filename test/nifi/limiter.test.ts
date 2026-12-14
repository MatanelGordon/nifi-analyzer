import { describe, expect, it } from 'vitest';
import { createLimiter, mapLimit } from '../../src/nifi/limiter.js';

/** Tasks that finish only when told to, so the tests need no clock. */
function createGate() {
	const started: number[] = [];
	const open = new Map<number, (error?: Error) => void>();
	return {
		started,
		task: (id: number) => (): Promise<number> => {
			started.push(id);
			return new Promise((resolve, reject) => open.set(id, error => error ? reject(error) : resolve(id)));
		},
		finish: async (id: number, error?: Error): Promise<void> => {
			open.get(id)?.(error);
			await new Promise(resolve => setImmediate(resolve));
		},
	};
}

describe('createLimiter', () => {
	it('never runs more than the allowed number at once and starts the rest in order', async () => {
		const gate = createGate();
		const limit = createLimiter(2);
		const all = Promise.all([1, 2, 3, 4].map(id => limit(gate.task(id))));
		expect(gate.started).toEqual([1, 2]);
		await gate.finish(2);
		expect(gate.started).toEqual([1, 2, 3]);
		await gate.finish(1);
		await gate.finish(3);
		await gate.finish(4);
		expect(await all).toEqual([1, 2, 3, 4]);
	});

	it('gives the place of a failed task to the next one', async () => {
		const gate = createGate();
		const limit = createLimiter(1);
		const first = limit(gate.task(1));
		const second = limit(gate.task(2));
		first.catch(() => undefined);
		await gate.finish(1, new Error('broken'));
		await expect(first).rejects.toThrow('broken');
		expect(gate.started).toEqual([1, 2]);
		await gate.finish(2);
		expect(await second).toBe(2);
	});
});

describe('mapLimit', () => {
	it('keeps the order of the items, whichever finishes first', async () => {
		const result = await mapLimit([30, 1, 10], 3, async (ms, index) => {
			for (let i = 0; i < ms; i++) await Promise.resolve();
			return `${index}:${ms}`;
		});
		expect(result).toEqual(['0:30', '1:1', '2:10']);
	});

	it('starts nothing more after a failure, and reports it when all that had started are done', async () => {
		const done: number[] = [];
		const work = mapLimit([1, 2, 3, 4], 2, async item => {
			if (item === 1) throw new Error('broken');
			await new Promise(resolve => setTimeout(resolve, 20));
			done.push(item);
		});
		await expect(work).rejects.toThrow('broken');
		expect(done).toEqual([2]);
	});

	it('returns nothing for nothing', async () => {
		expect(await mapLimit([], 3, async () => 1)).toEqual([]);
	});
});
