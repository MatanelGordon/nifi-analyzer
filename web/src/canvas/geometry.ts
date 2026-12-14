import type { Connection, ConnectableType, GroupFlow, Point } from '../types.js';

/** NiFi's own component sizes, so a flow looks here the way its author arranged it. */
export const SIZES = {
	processor: { width: 352, height: 128 },
	group: { width: 384, height: 176 },
	port: { width: 240, height: 48 },
	funnel: { width: 48, height: 48 },
} as const;
export const QUEUE_LABEL_WIDTH = 224;
const FIT_PADDING = 48;
const QUEUE_LABEL_HEIGHT = 60;
/** Room for one label of a connection, with its From, To and Name lines, and a gap. */
const LANE_HEIGHT = 110;
const LANE_WIDTH = QUEUE_LABEL_WIDTH + 24;

export interface Box extends Point { readonly width: number; readonly height: number }
export interface View extends Point { readonly scale: number }
export interface Size { readonly width: number; readonly height: number }

/** Small enough to show a flow of thousands of components at once. */
export const MIN_SCALE = 0.02;
export const MAX_SCALE = 2.5;
export const clampScale = (scale: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

const at = (position: Point, size: Size): Box => ({ x: position.x, y: position.y, ...size });

export interface Layout {
	/** Where everything an arrow can touch is, by component id. */
	readonly boxes: ReadonlyMap<string, Box>;
	readonly bounds: Box | null;
}

export function layoutOf(flow: GroupFlow): Layout {
	const boxes = new Map<string, Box>([
		...flow.processors.map(p => [p.id, at(p.position, SIZES.processor)] as const),
		...flow.groups.map(g => [g.id, at(g.position, SIZES.group)] as const),
		...flow.remoteGroups.map(r => [r.id, at(r.position, SIZES.group)] as const),
		...flow.ports.map(p => [p.id, at(p.position, SIZES.port)] as const),
		...flow.funnels.map(f => [f.id, at(f.position, SIZES.funnel)] as const),
	]);
	const labels = flow.labels.map(label => ({ x: label.x, y: label.y, width: label.width, height: label.height }));
	const bends = flow.connections.flatMap(c => c.bends.map(bend => ({
		x: bend.x - QUEUE_LABEL_WIDTH / 2, y: bend.y - QUEUE_LABEL_HEIGHT / 2, width: QUEUE_LABEL_WIDTH, height: QUEUE_LABEL_HEIGHT,
	})));
	return { boxes, bounds: boundsOf([...boxes.values(), ...labels, ...bends]) };
}

export function boundsOf(boxes: readonly Box[]): Box | null {
	if (boxes.length === 0) return null;
	const left = Math.min(...boxes.map(box => box.x));
	const top = Math.min(...boxes.map(box => box.y));
	const right = Math.max(...boxes.map(box => box.x + box.width));
	const bottom = Math.max(...boxes.map(box => box.y + box.height));
	return { x: left, y: top, width: right - left, height: bottom - top };
}

export const centerOf = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

export interface Route { readonly points: readonly Point[]; readonly label: Point }

/** An end inside a group belongs to the group's box on this canvas. */
const boxIdOf = (end: Connection['source'], boxes: ReadonlyMap<string, Box>): string | null =>
	[end.id, end.groupId].find(id => boxes.has(id)) ?? null;

export interface Drawn { readonly connection: Connection; readonly route: Route }

/** Every arrow of the canvas. Straight arrows between the same two components spread out, so no label hides another. */
export function routesOf(connections: readonly Connection[], boxes: ReadonlyMap<string, Box>): readonly Drawn[] {
	const pairOf = (c: Connection): string | null => (
		c.bends.length > 0 ? null : [boxIdOf(c.source, boxes), boxIdOf(c.destination, boxes)].sort().join()
	);
	const pairs = Map.groupBy(connections, pairOf);
	return connections.flatMap(connection => {
		const pair = pairOf(connection);
		const siblings = pair === null ? [connection] : pairs.get(pair) ?? [connection];
		const lane = siblings.indexOf(connection) - (siblings.length - 1) / 2;
		const route = routeOf(connection, boxes, lane);
		return route ? [{ connection, route }] : [];
	});
}

/** An arrow from edge to edge. `lane` moves a straight arrow aside, 0 keeps it straight. */
export function routeOf(connection: Connection, boxes: ReadonlyMap<string, Box>, lane = 0): Route | null {
	const source = boxes.get(boxIdOf(connection.source, boxes) ?? '');
	const destination = boxes.get(boxIdOf(connection.destination, boxes) ?? '');
	if (!source || !destination) return null;

	const bends = connection.bends.length > 0 || lane === 0 ? connection.bends : [besideMiddle(source, destination, lane)];
	const start = edgeToward(source, bends[0] ?? centerOf(destination));
	const end = edgeToward(destination, bends.at(-1) ?? centerOf(source));
	const label = bends.length > 0
		? bends[Math.floor((bends.length - 1) / 2)] ?? start
		: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
	return { points: [start, ...bends, end], label };
}

/** Next to the middle of the line between two boxes: above or below a flat line, left or right of a steep one. */
function besideMiddle(source: Box, destination: Box, lane: number): Point {
	const [from, to] = [centerOf(source), centerOf(destination)];
	const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
	const isFlat = Math.abs(to.x - from.x) >= Math.abs(to.y - from.y);
	return isFlat ? { ...middle, y: middle.y + lane * LANE_HEIGHT } : { ...middle, x: middle.x + lane * LANE_WIDTH };
}

/** Where the line from the middle of the box to the target leaves the box. */
export function edgeToward(box: Box, target: Point): Point {
	const center = centerOf(box);
	const [dx, dy] = [target.x - center.x, target.y - center.y];
	if (dx === 0 && dy === 0) return center;
	const reach = Math.min(
		dx === 0 ? Infinity : box.width / 2 / Math.abs(dx),
		dy === 0 ? Infinity : box.height / 2 / Math.abs(dy)
	);
	return { x: center.x + dx * reach, y: center.y + dy * reach };
}

export const pathOf = (points: readonly Point[]): string =>
	points.map((point, index) => `${index === 0 ? 'M' : 'L'}${round(point.x)} ${round(point.y)}`).join('');

const round = (value: number): number => Math.round(value * 10) / 10;

/** How much of the screen the panels hide, from each side. */
export interface Covered { readonly left: number; readonly right: number; readonly bottom: number }
const NOT_COVERED: Covered = { left: 0, right: 0, bottom: 0 };

/** Shows the whole box, but never larger than real size. */
export function fitView(box: Box, screen: Size, covered = NOT_COVERED): View {
	const width = Math.max(1, screen.width - covered.left - covered.right);
	const height = Math.max(1, screen.height - covered.bottom);
	const scale = clampScale(Math.min(
		1, (width - 2 * FIT_PADDING) / Math.max(1, box.width), (height - 2 * FIT_PADDING) / Math.max(1, box.height)
	));
	return centerView(centerOf(box), scale, screen, covered);
}

export function centerView(point: Point, scale: number, screen: Size, covered = NOT_COVERED): View {
	const middle = covered.left + (screen.width - covered.left - covered.right) / 2;
	return { scale, x: middle - point.x * scale, y: (screen.height - covered.bottom) / 2 - point.y * scale };
}

/** Whether a spot of the canvas is on the screen and not hidden behind a panel. */
export function isInView({ x, y }: Point, view: View, screen: Size, covered = NOT_COVERED): boolean {
	const [left, top] = [view.x + x * view.scale, view.y + y * view.scale];
	return left >= covered.left && left <= screen.width - covered.right && top >= 0 && top <= screen.height - covered.bottom;
}

/** Zooms while the given screen position keeps showing the same spot. */
export function zoomAt(view: View, factor: number, focus: Point): View {
	const scale = clampScale(view.scale * factor);
	const ratio = scale / view.scale;
	return { scale, x: focus.x - (focus.x - view.x) * ratio, y: focus.y - (focus.y - view.y) * ratio };
}

const PORT_TYPES: ReadonlySet<ConnectableType> = new Set(['INPUT_PORT', 'OUTPUT_PORT', 'REMOTE_INPUT_PORT', 'REMOTE_OUTPUT_PORT']);

/** True when this end of the arrow is a port inside a group that is drawn as one card here. */
export function isInsideGroup(connection: Connection, end: 'source' | 'destination'): boolean {
	const endpoint = connection[end];
	return endpoint.groupId !== connection.groupId && PORT_TYPES.has(endpoint.type);
}
