import { plural } from '../format.js';
import type { SearchHit } from '../types.js';

const MAX_HITS = 30;

/** NiFi finds these as well, but they have no place on the canvas. */
const ELSEWHERE: Partial<Record<SearchHit['kind'], string>> = { CONTROLLER_SERVICE: 'controller service', PARAMETER: 'parameter' };

export const hitsOnCanvas = (hits: readonly SearchHit[] | null): readonly SearchHit[] =>
	(hits ?? []).filter(hit => !(hit.kind in ELSEWHERE)).slice(0, MAX_HITS);

/**
 * What Enter opens. While the list still belongs to the text of a moment ago, that is nothing:
 * the first entry would be something the person did not ask for.
 */
export function chosenHit(text: string, searched: string, hits: readonly SearchHit[], active: number): SearchHit | null {
	return text.trim() === searched ? hits[active] ?? null : null;
}

/** Says what was found, when none of it can be opened here. */
export function nothingFound(searched: string, hits: readonly SearchHit[]): string {
	const elsewhere = Object.entries(ELSEWHERE)
		.map(([kind, name]) => ({ name, found: hits.filter(hit => hit.kind === kind).length }))
		.filter(({ found }) => found > 0)
		.map(({ name, found }) => plural(found, name));
	return elsewhere.length > 0 ? `Nothing on the canvas matches “${searched}”. NiFi found ${elsewhere.join(' and ')}.` : `Nothing matches “${searched}”.`;
}
