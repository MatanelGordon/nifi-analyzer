import type { ChangeRequest } from '../types.js';

const isOpen = (change: ChangeRequest): boolean => change.state === 'waiting' || change.state === 'running';

/** The ones that wait, oldest first: the AI client that asked first has waited longest. */
export const waitingOf = (changes: readonly ChangeRequest[] | null): readonly ChangeRequest[] =>
	(changes ?? []).filter(change => change.state === 'waiting').toSorted(byAge);

export interface Arranged { readonly open: readonly ChangeRequest[]; readonly closed: readonly ChangeRequest[] }

/**
 * Where each change goes on the page. Nothing that a person may be about to click moves: new
 * requests are added below, and a change that was open while the page was open keeps its place
 * after the decision. `kept` holds the ids of those.
 */
export function arrange(changes: readonly ChangeRequest[], kept: ReadonlySet<string>): Arranged {
	const isInFront = (change: ChangeRequest): boolean => isOpen(change) || kept.has(change.id);
	return {
		open: changes.filter(isInFront).toSorted(byAge),
		closed: changes.filter(change => !isInFront(change)).toSorted((a, b) => byAge(b, a)),
	};
}

/** The same set when nothing is new, so that React sees no change. */
export function keep(kept: ReadonlySet<string>, changes: readonly ChangeRequest[]): ReadonlySet<string> {
	const added = changes.filter(change => isOpen(change) && !kept.has(change.id)).map(change => change.id);
	return added.length > 0 ? new Set([...kept, ...added]) : kept;
}

function byAge(a: ChangeRequest, b: ChangeRequest): number {
	return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}
