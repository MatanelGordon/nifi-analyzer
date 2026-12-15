import { describe, expect, it } from 'vitest';
import { boundsOf, centerOf, centerView, edgeToward, fitView, isInView, MAX_SCALE, MIN_SCALE, pathOf, routeOf, routesOf, zoomAt, type Box } from '../src/canvas/geometry.js';
import type { Connection, Point } from '../src/types.js';

const box = (x: number, y: number, width = 100, height = 50): Box => ({ x, y, width, height });
const end = (id: string, groupId = 'here') => ({ id, groupId, name: id, type: 'PROCESSOR' as const });
const arrow = (from: string, to: string, change: Partial<Connection> = {}): Connection => ({
	id: `${from}>${to}`, readable: true, groupId: 'here', name: '', source: end(from), destination: end(to), relationships: [], bends: [],
	backPressureCount: 0, backPressureSize: '', expiration: '', loadBalance: null, queuedCount: 0, queuedBytes: 0, percentUsed: 0, percentUsedCount: 0, percentUsedBytes: 0,
	...change,
});
const boxes = new Map([['a', box(0, 0)], ['b', box(400, 0)], ['below', box(0, 400)], ['group', box(800, 0)]]);

describe('an arrow', () => {
	it('runs from edge to edge, with its label in the middle', () => {
		expect(routeOf(arrow('a', 'b'), boxes)).toEqual({ points: [{ x: 100, y: 25 }, { x: 400, y: 25 }], label: { x: 250, y: 25 } });
	});

	it('follows the bends its author made and puts the label on the middle one', () => {
		const bends = [{ x: 50, y: 200 }, { x: 450, y: 200 }, { x: 450, y: 150 }];
		const route = routeOf(arrow('a', 'b', { bends }), boxes);
		expect(route?.points).toEqual([{ x: 50, y: 50 }, ...bends, { x: 450, y: 50 }]);
		expect(route?.label).toEqual(bends[1]);
	});

	it('to a port inside a group ends at the box of the group', () => {
		expect(routeOf(arrow('a', 'b', { destination: end('port', 'group') }), boxes)?.points.at(-1)).toEqual({ x: 800, y: 25 });
	});

	it('to something that is not on this canvas is left out', () => {
		expect(routeOf(arrow('a', 'gone'), boxes)).toBeNull();
		expect(routesOf([arrow('a', 'gone'), arrow('a', 'b')], boxes)).toHaveLength(1);
	});
});

describe('several arrows between the same two components', () => {
	const labels = (...connections: Connection[]): readonly Point[] => routesOf(connections, boxes).map(drawn => drawn.route.label);
	const apart = (points: readonly Point[]): boolean =>
		points.every((p, i) => points.every((q, j) => i === j || Math.abs(p.x - q.x) >= 224 || Math.abs(p.y - q.y) >= 100));

	it.each([1, 2, 3, 4])('never hide each other’s labels (%i of them)', count => {
		const flat = Array.from({ length: count }, (_, i) => arrow(i % 2 ? 'a' : 'b', i % 2 ? 'b' : 'a', { id: String(i) }));
		expect(apart(labels(...flat))).toBe(true);
		const steep = Array.from({ length: count }, (_, i) => arrow('a', 'below', { id: String(i) }));
		expect(apart(labels(...steep))).toBe(true);
	});

	it('leave the ones alone that were bent by hand', () => {
		const bends = [{ x: 250, y: 300 }];
		expect(labels(arrow('a', 'b'), arrow('a', 'b', { id: 'bent', bends }))).toEqual([{ x: 250, y: 25 }, bends[0]]);
	});
});

describe('the view', () => {
	it('shows everything, in the part that side panels leave free', () => {
		const screen = { width: 1000, height: 600 };
		const all = box(0, 0, 4000, 1000);
		const view = fitView(all, screen, { left: 200, right: 0, bottom: 0 });
		expect(view.x).toBeGreaterThanOrEqual(200);
		expect(view.x + all.width * view.scale).toBeLessThanOrEqual(1000);
		expect(view.y + all.height * view.scale).toBeLessThanOrEqual(600);
	});

	it('shows everything of a flow with hundreds of components', () => {
		const all = box(0, 0, 16_000, 7000);
		const view = fitView(all, { width: 1440, height: 780 }, { left: 272, right: 0, bottom: 0 });
		expect(view.x).toBeGreaterThanOrEqual(272);
		expect(view.x + all.width * view.scale).toBeLessThanOrEqual(1440);
	});

	it('knows what is on the screen and not behind a panel', () => {
		const [view, screen] = [{ x: -100, y: 0, scale: 0.5 }, { width: 1000, height: 600 }];
		const isVisible = (x: number, y: number) => isInView({ x, y }, view, screen, { left: 200, right: 300, bottom: 0 });
		expect([isVisible(800, 600), isVisible(500, 600), isVisible(1700, 600), isVisible(800, 1300), isVisible(800, -10)]).toEqual([true, false, false, false, false]);
	});

	it('leaves room for a panel that comes from below', () => {
		const screen = { width: 1000, height: 600 };
		const covered = { left: 200, right: 0, bottom: 360 };
		const view = fitView(box(0, 0, 4000, 1000), screen, covered);
		expect(view.y + 1000 * view.scale).toBeLessThanOrEqual(240);
		const center = centerView({ x: 50, y: 50 }, 1, screen, covered);
		expect([center.x + 50, center.y + 50]).toEqual([600, 120]);
		expect(isInView({ x: 50, y: 50 }, center, screen, covered)).toBe(true);
		expect(isInView({ x: 50, y: 300 }, center, screen, covered)).toBe(false);
	});

	it('is never larger than real size', () => expect(fitView(box(0, 0, 10, 10), { width: 1000, height: 600 }).scale).toBe(1));

	it('keeps the spot under the pointer while zooming, within its limits', () => {
		const focus = { x: 300, y: 200 };
		const before = { x: 10, y: 20, scale: 0.5 };
		const after = zoomAt(before, 1.5, focus);
		expect((focus.x - after.x) / after.scale).toBeCloseTo((focus.x - before.x) / before.scale);
		expect((focus.y - after.y) / after.scale).toBeCloseTo((focus.y - before.y) / before.scale);
		expect(zoomAt(before, 1000, focus).scale).toBe(MAX_SCALE);
		expect(zoomAt(before, 0.0001, focus).scale).toBe(MIN_SCALE);
	});

	it('of an empty canvas has no bounds', () => {
		expect(boundsOf([])).toBeNull();
		expect(boundsOf([box(-10, 0), box(100, 100)])).toEqual(box(-10, 0, 210, 150));
	});
});

it('lines leave a box at its edge, and paths are short', () => {
	expect(edgeToward(box(0, 0), { x: 50, y: 500 })).toEqual({ x: 50, y: 50 });
	expect(edgeToward(box(0, 0), centerOf(box(0, 0)))).toEqual({ x: 50, y: 25 });
	expect(pathOf([{ x: 0, y: 1.234 }, { x: 10, y: 20 }])).toBe('M0 1.2L10 20');
});
