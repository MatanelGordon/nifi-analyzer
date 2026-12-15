import { describe, expect, it } from 'vitest';
import { reuse } from '../src/hooks/reuse.js';

describe('the next answer of the server', () => {
	const before = { groups: [{ id: 'a', queued: 1, tags: ['x'] }, { id: 'b', queued: 2, tags: [] }], path: [{ id: 'root' }] };
	const copy = <T>(value: T): T => structuredClone(value);

	it('is the previous one when nothing changed', () => expect(reuse(before, copy(before))).toBe(before));

	it('only replaces what changed', () => {
		const next = copy(before);
		const changed = { ...next, groups: [next.groups[0], { ...next.groups[1], queued: 3 }] };
		const result = reuse(before, changed);
		expect(result).toEqual(changed);
		expect(result.path).toBe(before.path);
		expect(result.groups[0]).toBe(before.groups[0]);
		expect(result.groups[1]).not.toBe(before.groups[1]);
	});

	it.each([
		['nothing before', null, { a: 1 }], ['a key less', { a: 1, b: 2 }, { a: 1 }], ['a key more', { a: 1 }, { a: 1, b: undefined }], ['a list that got shorter', [1, 2], [1]],
		['a list that became an object', ['x'], { 0: 'x' }], ['null now', { a: { b: 1 } }, { a: null }], ['plain values', 1, 2],
	])('is right after %s', (_, previous, next) => expect(reuse<unknown>(previous, next)).toStrictEqual(next));
});
