import { describe, expect, it } from 'vitest';
import { freePosition } from '../../src/changes/layout.js';
import type { GroupFlow, Point } from '../../src/nifi/model.js';
import { aFlow, aGroup, aPort, aProcessor } from '../support/models.js';

const GROUP = { width: 384, height: 176 };
const PROCESSOR = { width: 352, height: 128 };

const covers = (a: Point, aSize: typeof GROUP, b: Point, bSize: typeof GROUP): boolean =>
	a.x < b.x + bSize.width && b.x < a.x + aSize.width && a.y < b.y + bSize.height && b.y < a.y + aSize.height;

describe('the spot for a new component', () => {
	it('is the origin of an empty canvas', () => {
		expect(freePosition(aFlow(), 'group')).toEqual({ x: 0, y: 0 });
	});

	it('is next to what is there, in reading order', () => {
		const first = aGroup({ id: 'a', position: { x: 100, y: 200 } });
		const second = freePosition(aFlow({ groups: [first] }), 'group');
		expect(second.y).toBe(200);
		expect(second.x).toBeGreaterThan(100 + GROUP.width);
	});

	it('never covers another component, however many are added', () => {
		let flow: GroupFlow = aFlow({ processors: [aProcessor({ id: 'p', position: { x: -300, y: -50 } }), aProcessor({ id: 'q', position: { x: 433, y: 333 } })] });
		for (let i = 0; i < 20; i++) {
			const spot = freePosition(flow, 'group');
			expect(flow.groups.some(group => covers(spot, GROUP, group.position, GROUP))).toBe(false);
			expect(flow.processors.some(processor => covers(spot, GROUP, processor.position, PROCESSOR))).toBe(false);
			flow = { ...flow, groups: [...flow.groups, aGroup({ id: `g${i}`, position: spot })] };
		}
	});

	it('also avoids ports, funnels, labels and remote groups', () => {
		const occupied = { x: 0, y: 0 };
		const flows: readonly GroupFlow[] = [
			aFlow({ ports: [aPort({ id: 'p', position: occupied })] }),
			aFlow({ funnels: [{ id: 'f', position: occupied }] }),
			aFlow({ labels: [{ id: 'l', ...occupied, text: '', width: 150, height: 150, color: null }] }),
			aFlow({ remoteGroups: [{ id: 'r', readable: true, name: 'r', position: occupied, targetUri: '', transmitting: false }] }),
		];
		for (const flow of flows) expect(freePosition(flow, 'port')).not.toEqual(occupied);
	});

	it('is below everything when the whole grid is taken', () => {
		const wall = { id: 'l', x: 0, y: 0, text: '', width: 100_000, height: 1_000_000, color: null };
		expect(freePosition(aFlow({ labels: [wall] }), 'group').y).toBeGreaterThan(1_000_000);
	});
});
