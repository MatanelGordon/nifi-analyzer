import { describe, expect, it } from 'vitest';
import { chosenHit, hitsOnCanvas, nothingFound } from '../src/shell/search.js';
import type { SearchHit } from '../src/types.js';

const hit = (name: string, kind: SearchHit['kind'] = 'PROCESSOR'): SearchHit => ({ kind, id: name, name, groupId: 'g', groupName: 'Deliver', matches: [] });

describe('the search box', () => {
	const hits = [hit('step 000'), hit('step 001')];

	it('opens the marked entry with Enter', () => {
		expect(chosenHit(' step 0 ', 'step 0', hits, 1)).toBe(hits[1]);
		expect(chosenHit('step 0', 'step 0', [], 0)).toBeNull();
	});

	it('opens nothing while the list still belongs to an older text', () => {
		expect(chosenHit('step 029', 'step 0', hits, 0)).toBeNull();
	});

	it('only offers what is on the canvas, and not more than fits a list', () => {
		expect(hitsOnCanvas([hit('pool', 'CONTROLLER_SERVICE'), hit('a'), hit('url', 'PARAMETER'), hit('note', 'LABEL')]).map(({ name }) => name)).toEqual(['a', 'note']);
		expect(hitsOnCanvas(Array.from({ length: 100 }, (_, i) => hit(String(i))))).toHaveLength(30);
		expect(hitsOnCanvas(null)).toEqual([]);
	});

	it('says when NiFi found something that has no place on the canvas', () => {
		expect(nothingFound('dbcp', [])).toBe('Nothing matches “dbcp”.');
		expect(nothingFound('dbcp', [hit('DBCP pool', 'CONTROLLER_SERVICE')])).toBe('Nothing on the canvas matches “dbcp”. NiFi found 1 controller service.');
		expect(nothingFound('db', [hit('a', 'CONTROLLER_SERVICE'), hit('b', 'CONTROLLER_SERVICE'), hit('c', 'PARAMETER')])).toBe('Nothing on the canvas matches “db”. NiFi found 2 controller services and 1 parameter.');
	});
});
