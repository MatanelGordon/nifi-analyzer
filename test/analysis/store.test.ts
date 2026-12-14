import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readHistory, readTables } from '../../src/analysis/report.js';
import { createStore } from '../../src/analysis/store.js';
import { useResources } from '../support/cleanup.js';
import { rows, writeDatabase } from '../support/database.js';
import { aConnection, aFlow, aGroup, anEvent, aPoint, aProcessor } from '../support/models.js';

const resources = useResources();
const write = (fill: Parameters<typeof writeDatabase>[1]): string => writeDatabase(path.join(resources.tempDir(), 'a.db'), fill);

describe('the database', () => {
	it('keeps the shape of the flow: groups with their path, processors and properties', () => {
		const filePath = write(store => {
			store.saveGroup(aFlow({ groups: [aGroup({ id: 'g1', name: 'Deliver', comments: 'out', version: { flowName: 'deliver', version: '4', state: 'STALE' } })] }));
			store.saveGroup(aFlow({
				id: 'g1', name: 'Deliver', parentId: 'root-id', path: [{ id: 'root-id', name: 'NiFi Flow' }, { id: 'g1', name: 'Deliver' }],
				processors: [aProcessor({ id: 'p1', name: 'Enrich', groupId: 'g1', status: 'Invalid', validationErrors: ['one', 'two'], properties: { URL: 'http://a', Proxy: null } })],
			}));
		});
		expect(rows(filePath, 'SELECT name, parent_id, path, depth, comments, version_flow_name, version, version_state FROM process_groups ORDER BY depth')).toEqual([
			{ name: 'NiFi Flow', parent_id: null, path: 'NiFi Flow', depth: 0, comments: null, version_flow_name: null, version: null, version_state: null },
			{ name: 'Deliver', parent_id: 'root-id', path: 'NiFi Flow / Deliver', depth: 1, comments: 'out', version_flow_name: 'deliver', version: '4', version_state: 'STALE' },
		]);
		expect(rows(filePath, 'SELECT name, pg_id, run_status, validation_errors FROM processors_info')).toEqual([{ name: 'Enrich', pg_id: 'g1', run_status: 'Invalid', validation_errors: 'one\ntwo' }]);
		expect(rows(filePath, 'SELECT name, value FROM processors_properties ORDER BY name')).toEqual([{ name: 'Proxy', value: null }, { name: 'URL', value: 'http://a' }]);
	});

	it('keeps connections with both ends and their queues', () => {
		const filePath = write(store => store.saveGroup(aFlow({
			connections: [
				aConnection('a', { id: 'port', type: 'OUTPUT_PORT', name: 'out', groupId: 'g2' }, { name: '', relationships: [], queuedCount: 5, percentUsedBytes: 40, loadBalance: { strategy: 'ROUND_ROBIN', partitionAttribute: null, compression: 'DO_NOT_COMPRESS', status: 'LOAD_BALANCE_INACTIVE' } }),
				aConnection('a', 'b', { relationships: ['success', 'retry'] }),
			],
		})));
		expect(rows(filePath, 'SELECT name, is_load_balanced, load_balance_strategy, relationships, queued_count, percent_used_bytes FROM connections_info ORDER BY name')).toEqual([
			{ name: 'NO_NAME', is_load_balanced: 1, load_balance_strategy: 'ROUND_ROBIN', relationships: null, queued_count: 5, percent_used_bytes: 40 },
			{ name: 'success', is_load_balanced: 0, load_balance_strategy: null, relationships: 'success, retry', queued_count: 0, percent_used_bytes: 0 },
		]);
		expect(rows(filePath, 'SELECT id, type, pg_id FROM connections_targets ORDER BY id')).toEqual([
			{ id: 'a', type: 'PROCESSOR', pg_id: 'root-id' }, { id: 'b', type: 'PROCESSOR', pg_id: 'root-id' }, { id: 'port', type: 'OUTPUT_PORT', pg_id: 'g2' },
		]);
	});

	it('keeps history for the whole cluster and for each node', () => {
		const filePath = write(store => {
			store.saveGroup(aFlow({ processors: [aProcessor({ id: 'p' })] }));
			store.saveHistory('p', { total: [aPoint(2, { taskCount: 8 }), aPoint(1, { taskCount: 4 })], nodes: [{ id: 'n1', address: 'node1', apiPort: 8080, points: [aPoint(1, { taskCount: 4 })] }] });
		});
		expect(rows(filePath, 'SELECT id, address, api_port FROM nodes_info ORDER BY id')).toEqual([{ id: 'TOTAL', address: 'no_address', api_port: 0 }, { id: 'n1', address: 'node1', api_port: 8080 }]);
		expect(readHistory(filePath, 'p').map(point => [point.timestamp, point.taskCount])).toEqual([[1, 4], [2, 8]]);
		expect(readHistory(filePath, 'unknown')).toEqual([]);
	});

	it('keeps events of components that are no processor, and of nodes without history', () => {
		const filePath = write(store => {
			store.saveProvenance([anEvent({ eventId: 1, componentId: 'some-port', nodeId: 'n9', nodeAddress: null, contentEqual: true, time: null, parentUuids: ['p1'], childUuids: ['c1', 'c2'] })]);
		});
		expect(rows(filePath, 'SELECT processor_id, node_id, content_equal, event_time FROM provenance_events')).toEqual([{ processor_id: null, node_id: 'n9', content_equal: 1, event_time: null }]);
		expect(rows(filePath, 'SELECT address FROM nodes_info')).toEqual([{ address: 'unknown' }]);
		const own = anEvent({ eventId: 1 }).flowFileUuid;
		expect(rows(filePath, 'SELECT parent_flowfile_uuid AS parent, child_flowfile_uuid AS child FROM provenance_events_flowfile_relationships ORDER BY child')).toEqual([
			{ parent: own, child: 'c1' }, { parent: own, child: 'c2' }, { parent: 'p1', child: own },
		]);
	});

	it('keeps messages, issues and facts about the run', () => {
		const filePath = write(store => {
			store.saveBulletins([{ level: 'ERROR', message: 'broken', sourceId: 's', sourceName: 'S', groupId: null, nodeAddress: 'node1:8080', time: '10:00:00 IST' }]);
			store.saveIssue({ step: 'metrics', componentId: 's', componentName: 'S', message: 'no access' });
			store.saveInfo({ nodes_total: 3, group_name: 'x', missing: null });
			store.saveInfo({ group_name: 'y' });
		});
		expect(rows(filePath, 'SELECT level, component_id, node_address, time FROM bulletins')).toEqual([{ level: 'ERROR', component_id: 's', node_address: 'node1:8080', time: '10:00:00 IST' }]);
		expect(rows(filePath, 'SELECT step, component_name, message FROM collection_issues')).toEqual([{ step: 'metrics', component_name: 'S', message: 'no access' }]);
		expect(rows(filePath, 'SELECT key, value FROM analysis_info ORDER BY key')).toEqual([{ key: 'group_name', value: 'y' }, { key: 'missing', value: null }, { key: 'nodes_total', value: '3' }]);
	});

	it('replaces an older file and is a single file when finished', () => {
		const directory = resources.tempDir();
		const filePath = path.join(directory, 'a.db');
		writeFileSync(filePath, 'not a database');
		writeFileSync(`${filePath}-journal`, 'left over');
		writeDatabase(filePath, store => store.saveInfo({ a: 1 }));
		expect(readdirSync(directory)).toEqual(['a.db']);
		expect(rows(filePath, 'PRAGMA journal_mode')).toEqual([{ journal_mode: 'delete' }]);
		expect(rows(filePath, 'PRAGMA foreign_key_check')).toEqual([]);
	});

	it('can be given up half way', () => {
		const filePath = path.join(resources.tempDir(), 'a.db');
		const store = createStore(filePath);
		store.abandon();
		expect(() => store.saveInfo({ a: 1 })).toThrow();
		expect(existsSync(filePath)).toBe(true);
	});

	it('tells which tables and columns it has and how full they are', () => {
		const tables = readTables(write(store => store.saveInfo({ a: 1, b: 2 })));
		expect(tables.map(table => table.name)).toEqual([
			'analysis_info', 'process_groups', 'processors_info', 'processors_properties', 'nodes_info', 'processors_status_history', 'connections_targets',
			'connections_info', 'bulletins', 'provenance_events', 'provenance_events_attributes', 'provenance_events_flowfile_relationships', 'collection_issues',
		]);
		expect(tables[0]).toEqual({ name: 'analysis_info', rows: 2, columns: [{ name: 'key', type: 'VARCHAR' }, { name: 'value', type: 'VARCHAR' }] });
	});
});
