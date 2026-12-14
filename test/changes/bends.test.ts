import { describe, expect, it } from 'vitest';
import { bendsFor } from '../../src/changes/layout.js';
import { aConnection, aFlow, aGroup, aProcessor } from '../support/models.js';

const a = aProcessor({ id: 'a', position: { x: 0, y: 0 } });
const right = aProcessor({ id: 'right', position: { x: 600, y: 0 } });
const below = aProcessor({ id: 'below', position: { x: 0, y: 400 } });
const end = (id: string, groupId = 'root') => ({ id, groupId, type: 'PROCESSOR' as const, name: id });
const arrow = (from: string, to: string, bends: readonly { x: number; y: number }[] = []) =>
	aConnection(end(from), end(to), { bends });

describe('the shape of a new arrow', () => {
	it('is straight when nothing is in its way', () => {
		const flow = aFlow({ processors: [a, right, below], connections: [arrow('a', 'below')] });
		expect(bendsFor(flow, end('a'), end('right'))).toEqual([]);
	});

	it('loops beside a processor that is connected to itself, or NiFi would not show it', () => {
		const bends = bendsFor(aFlow({ processors: [a] }), end('a'), end('a'));
		expect(bends).toHaveLength(2);
		for (const bend of bends) expect(bend.x).toBeGreaterThan(352);
		expect(bends[0]?.y).toBeLessThan(64);
		expect(bends[1]?.y).toBeGreaterThan(64);
	});

	it('passes beside a straight arrow between the same two, in either direction', () => {
		const flat = aFlow({ processors: [a, right], connections: [arrow('right', 'a')] });
		expect(bendsFor(flat, end('a'), end('right'))).toEqual([{ x: 476, y: 64 + 110 }]);
		const steep = aFlow({ processors: [a, below], connections: [arrow('a', 'below')] });
		expect(bendsFor(steep, end('a'), end('below'))).toEqual([{ x: 176 + 248, y: 264 }]);
	});

	it('gives every further arrow its own place', () => {
		const first = aFlow({ processors: [a, right], connections: [arrow('a', 'right')] });
		const second = bendsFor(first, end('a'), end('right'));
		const third = bendsFor({ ...first, connections: [...first.connections, arrow('a', 'right', second)] }, end('a'), end('right'));
		expect(third).toEqual([{ x: 476, y: 64 - 110 }]);
	});

	it('treats a port inside a group as the box of that group', () => {
		const flow = aFlow({ groups: [aGroup({ id: 'g', position: { x: 600, y: 0 } })], processors: [a], connections: [] });
		expect(bendsFor(flow, end('a'), end('port', 'g'))).toEqual([]);
		const taken = { ...flow, connections: [aConnection(end('a'), end('other-port', 'g'))] };
		expect(bendsFor(taken, end('a'), end('port', 'g'))).toHaveLength(1);
	});

	it('is straight when an end is not on the canvas yet', () => {
		expect(bendsFor(aFlow({ processors: [a] }), end('a'), end('new', 'elsewhere'))).toEqual([]);
	});
});
