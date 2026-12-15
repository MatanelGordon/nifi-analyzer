import type { GroupFlow, Point } from '../types.js';
import { centerOf, routeOf, type Layout } from './geometry.js';

/** Where a component of this canvas is: the middle of its box, or the label of a connection. Null when it is not here. */
export function placeOf(flow: GroupFlow, layout: Layout, id: string): Point | null {
	const label = flow.labels.find(candidate => candidate.id === id);
	const box = layout.boxes.get(id) ?? label;
	if (box) return centerOf(box);
	const connection = flow.connections.find(candidate => candidate.id === id);
	return connection ? routeOf(connection, layout.boxes)?.label ?? null : null;
}

export const isHere = (flow: GroupFlow, layout: Layout, id: string): boolean =>
	placeOf(flow, layout, id) !== null || flow.connections.some(connection => connection.id === id);

/** Where the link to the end of a connection goes. A port inside a group is drawn as part of that group. */
export function linkTarget(flow: GroupFlow, end: { readonly id: string; readonly groupId: string }): string | null {
	const drawn = [...flow.processors, ...flow.ports, ...flow.funnels, ...flow.groups, ...flow.remoteGroups];
	return [end.id, end.groupId].find(id => drawn.some(component => component.id === id)) ?? null;
}
