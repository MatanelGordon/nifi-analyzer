import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readFindings, readQueueRows } from '../../src/analysis/findings.js';
import type { Connection } from '../../src/nifi/model.js';
import type { Finding } from '../../src/shared/api.js';
import { useResources } from '../support/cleanup.js';
import { inDatabase, writeDatabase } from '../support/database.js';
import { aConnection, aFlow, aProcessor } from '../support/models.js';

const resources = useResources();

const arrow = (from: string, to: string, percentUsedCount = 100, queuedCount = 10): Connection => aConnection(from, to, { percentUsedCount, queuedCount });

function blockedBy(...connections: readonly Connection[]): Finding[] {
	const ids = new Set(connections.flatMap(c => [c.source.id, c.destination.id]));
	const filePath = writeDatabase(path.join(resources.tempDir(), 'a.db'), store =>
		store.saveGroup(aFlow({ processors: [...ids].map(id => aProcessor({ id })), connections })));
	return inDatabase(filePath, readFindings).filter(finding => finding.kind === 'back-pressure');
}
const culprits = (findings: readonly Finding[]): string[] => findings.map(finding => finding.component.id);

describe('a full queue', () => {
	it('is reported at the step that cannot keep up, with the ones it holds back', () => {
		const [finding, ...others] = blockedBy(arrow('a', 'slow', 100, 1500));
		expect(others).toEqual([]);
		expect(finding).toMatchObject({
			severity: 'critical', component: { id: 'slow', groupPath: 'NiFi Flow' }, connectionId: 'a->slow',
			title: '“slow” cannot keep up and blocks the flow', detail: '1,500 FlowFiles wait for it and the queue is full. This holds back “a”.',
		});
	});

	it('names only the last step of a chain of full queues, not every step', () => {
		const findings = blockedBy(arrow('a', 'b'), arrow('b', 'c'), arrow('c', 'slow'));
		expect(culprits(findings)).toEqual(['slow']);
		expect(findings[0]?.detail).toContain('This holds back “c”, “b”, “a”.');
	});

	it('shortens a long list of blocked steps', () => {
		const findings = blockedBy(...['a', 'b', 'c', 'd', 'e'].map(id => arrow(id, 'slow')));
		expect(findings[0]?.detail).toMatch(/holds back “.”, “.”, “.” and 2 more\./);
	});

	it('reports every step of a loop, because none of them is the last', () => {
		expect(culprits(blockedBy(arrow('a', 'b'), arrow('b', 'a'))).toSorted()).toEqual(['a', 'b']);
	});

	it('reports a step that sends its failures back to itself', () => {
		expect(culprits(blockedBy(arrow('a', 'retrying'), arrow('retrying', 'retrying')))).toEqual(['retrying']);
	});

	it('still reports a blocked loop when another, unrelated queue is full as well', () => {
		expect(culprits(blockedBy(arrow('a', 'retrying'), arrow('retrying', 'retrying'), arrow('x', 'slow'))).toSorted()).toEqual(['retrying', 'slow']);
	});

	it('is full when either limit is reached, number or size', () => {
		expect(blockedBy(aConnection('a', 'slow', { percentUsedCount: 1, percentUsedBytes: 100 }))[0]?.severity).toBe('critical');
	});
});

describe('a queue that is filling up', () => {
	it('is a warning from 80 percent on', () => {
		expect(blockedBy(arrow('a', 'b', 79))).toEqual([]);
		expect(blockedBy(arrow('a', 'b', 80, 8000))).toMatchObject([{ severity: 'warning', title: '“b” is falling behind', detail: '8,000 FlowFiles wait for it. Its queue is 80% full.' }]);
	});

	it('is not reported when it only fills up because a later queue is full', () => {
		expect(culprits(blockedBy(arrow('a', 'b', 85), arrow('b', 'slow')))).toEqual(['slow']);
	});

	it('adds up all queues before the same step and points to the fullest', () => {
		expect(blockedBy(arrow('a', 'x', 85, 100), arrow('b', 'x', 95, 200))).toMatchObject([{ connectionId: 'b->x', detail: '300 FlowFiles wait for it. Its queue is 95% full.' }]);
	});
});

describe('the list of queues', () => {
	it('starts with the fullest and has names for both ends', () => {
		const filePath = writeDatabase(path.join(resources.tempDir(), 'a.db'), store => store.saveGroup(aFlow({
			connections: [arrow('a', 'b', 10, 5), aConnection('b', { id: 'p', type: 'OUTPUT_PORT', name: 'out' }, { percentUsedBytes: 60, queuedCount: 1, queuedBytes: 99 })],
		})));
		expect(inDatabase(filePath, db => readQueueRows(db, 10))).toMatchObject([
			{ source: 'b', destination: 'out', percentUsed: 60, queuedCount: 1, queuedBytes: 99, groupPath: 'NiFi Flow' }, { source: 'a', destination: 'b', percentUsed: 10 },
		]);
		expect(inDatabase(filePath, db => readQueueRows(db, 1))).toHaveLength(1);
	});
});
