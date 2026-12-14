import { describe, expect, it } from 'vitest';
import { arrange, keep, waitingOf } from '../src/changes/order.js';
import type { ChangeRequest, ChangeState } from '../src/types.js';

const change = (id: string, createdAt: number, state: ChangeState = 'waiting'): ChangeRequest => ({
	id, state, createdAt, reason: null, requestedBy: 'a test', steps: [], expiresAt: createdAt + 900_000, decidedAt: null, decidedVia: null, finishedAt: null, error: null,
});
const ids = (changes: readonly ChangeRequest[]): readonly string[] => changes.map(({ id }) => id);

describe('the changes on the page', () => {
	it('wait in the order they came, so that a new one goes below the one being read', () => {
		const before = [change('first', 1)];
		const after = [change('second', 2), ...before];
		expect(ids(arrange(before, new Set()).open)).toEqual(['first']);
		expect(ids(arrange(after, new Set()).open)).toEqual(['first', 'second']);
		expect(ids(waitingOf([...after, change('done', 0, 'done')]))).toEqual(['first', 'second']);
		expect(waitingOf(null)).toEqual([]);
	});

	it.each<ChangeState>(['running', 'done', 'rejected', 'failed', 'expired'])('keep their place once %s, while the page is open', state => {
		const kept = keep(new Set(), [change('first', 1), change('second', 2)]);
		const { open, closed } = arrange([change('first', 1, state), change('second', 2), change('older', 0, 'done')], kept);
		expect(ids(open)).toEqual(['first', 'second']);
		expect(ids(closed)).toEqual(['older']);
	});

	it('that were over before the page was opened are listed newest first', () => {
		const list = [change('a', 1, 'done'), change('b', 3, 'rejected'), change('c', 2, 'expired')];
		expect(ids(arrange(list, keep(new Set(), list)).closed)).toEqual(['b', 'c', 'a']);
	});

	it('are remembered without causing another round when nothing is new', () => {
		const kept = keep(new Set(), [change('first', 1)]);
		expect(keep(kept, [change('first', 1, 'done')])).toBe(kept);
	});
});
