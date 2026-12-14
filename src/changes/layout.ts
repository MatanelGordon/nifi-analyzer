import type { GroupFlow, Point } from '../nifi/model.js';

interface Size { readonly width: number; readonly height: number }
interface Box extends Size, Point {}

/** Sizes NiFi draws its components in. */
const SIZES = {
	group: { width: 384, height: 176 },
	processor: { width: 352, height: 128 },
	port: { width: 240, height: 80 },
	funnel: { width: 48, height: 48 },
} as const satisfies Record<string, Size>;

const GAP_X = 160;
const GAP_Y = 120;
const COLUMNS = 4;
const MAX_ROWS = 500;

/** The first free spot on the canvas in reading order, so new components never cover others. */
export function freePosition(flow: GroupFlow, kind: 'group' | 'port'): Point {
	const size = SIZES[kind];
	const boxes: readonly Box[] = [
		...flow.groups.map(c => ({ ...c.position, ...SIZES.group })),
		...flow.remoteGroups.map(c => ({ ...c.position, ...SIZES.group })),
		...flow.processors.map(c => ({ ...c.position, ...SIZES.processor })),
		...flow.ports.map(c => ({ ...c.position, ...SIZES.port })),
		...flow.funnels.map(c => ({ ...c.position, ...SIZES.funnel })),
		...flow.labels.map(({ x, y, width, height }) => ({ x, y, width, height })),
	];
	if (boxes.length === 0) return { x: 0, y: 0 };

	const left = Math.min(...boxes.map(box => box.x));
	const top = Math.min(...boxes.map(box => box.y));
	for (let row = 0; row < MAX_ROWS; row++) {
		for (let column = 0; column < COLUMNS; column++) {
			const spot = { x: left + column * (SIZES.group.width + GAP_X), y: top + row * (size.height + GAP_Y) };
			if (!boxes.some(box => overlaps(box, { ...spot, ...size }))) return spot;
		}
	}
	return { x: left, y: Math.max(...boxes.map(box => box.y + box.height)) + GAP_Y };
}

/** Counts the gap as part of the box, which leaves room for connection labels. */
function overlaps(a: Box, b: Box): boolean {
	return a.x < b.x + b.width + GAP_X / 2 && b.x < a.x + a.width + GAP_X / 2
		&& a.y < b.y + b.height + GAP_Y / 2 && b.y < a.y + a.height + GAP_Y / 2;
}
