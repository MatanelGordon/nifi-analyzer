import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { useResources } from '../support/cleanup.js';
import { clientFor } from '../support/client.js';
import { collectInto } from '../support/collecting.js';
import { rows, writeDatabase } from '../support/database.js';
import { aFlow, anEvent, aProcessor } from '../support/models.js';

const resources = useResources();
const START = Date.UTC(2026, 11, 14, 19, 0, 0);

/**
 * The crash that started this project. Every node of a cluster numbers its events from 1, and NiFi sends the id as
 * `<node id><number>`. Read as a number that was NaN, stored as NULL, and the attributes failed with a constraint error.
 * The first fix hid the error by skipping every event of a cluster. See ADR-0002.
 */
describe('regression: a cluster where two nodes report the same event number', () => {
	it('stores both events, each with its own attributes, and reports no problem', async () => {
		const nifi = await resources.nifi({ nodes: ['node1', 'node2'] });
		const { id } = nifi.flow.addProcessor({ name: 'Generate', state: 'RUNNING' });
		nifi.provenance.add(
			{ eventId: 12, node: 0, time: START, componentId: id, attributes: { filename: 'from-node-1', region: 'north' } },
			{ eventId: 12, node: 1, time: START + 10, componentId: id, attributes: { filename: 'from-node-2', region: 'south' } },
		);

		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi));

		expect(summary).toMatchObject({ events: 2, issues: 0 });
		expect(rows(filePath, `
			SELECT n.address, e.nifi_event_id, a.name, a.value FROM provenance_events e
			JOIN nodes_info n ON n.id = e.node_id JOIN provenance_events_attributes a ON a.event_id = e.id ORDER BY n.address, a.name`)).toEqual([
			{ address: 'node1:8080', nifi_event_id: 12, name: 'filename', value: 'from-node-1' },
			{ address: 'node1:8080', nifi_event_id: 12, name: 'region', value: 'north' },
			{ address: 'node2:8080', nifi_event_id: 12, name: 'filename', value: 'from-node-2' },
			{ address: 'node2:8080', nifi_event_id: 12, name: 'region', value: 'south' },
		]);
		expect(rows(filePath, 'SELECT id FROM provenance_events WHERE id IS NULL OR typeof(id) <> \'integer\'')).toEqual([]);
	});

	it('counts an event once, however often the same node reports it', () => {
		const filePath = writeDatabase(path.join(resources.tempDir(), 'a.db'), store => {
			store.saveGroup(aFlow({ processors: [aProcessor({ id: 'generate' })] }));
			const [one, two] = [anEvent({ eventId: 5, nodeId: 'n1' }), anEvent({ eventId: 5, nodeId: 'n2' })];
			expect(store.saveProvenance([one, two])).toBe(2);
			expect(store.saveProvenance([one, two])).toBe(0);
		});
		expect(rows(filePath, 'SELECT COUNT(*) AS events FROM provenance_events')).toEqual([{ events: 2 }]);
	});

	it('also counts an event once on a standalone NiFi, where the node is unknown', () => {
		const filePath = writeDatabase(path.join(resources.tempDir(), 'a.db'), store => {
			store.saveGroup(aFlow({ processors: [aProcessor({ id: 'generate' })] }));
			expect(store.saveProvenance([anEvent({ eventId: 5 })])).toBe(1);
			expect(store.saveProvenance([anEvent({ eventId: 5 })])).toBe(0);
		});
		expect(rows(filePath, 'SELECT node_id, COUNT(*) AS events FROM provenance_events')).toEqual([{ node_id: null, events: 1 }]);
	});
});
