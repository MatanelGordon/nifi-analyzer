import { describe, expect, it } from 'vitest';
import { getBulletins, getCluster, getControllerServices, getFlowStatus, getGroupFlow, getInfo, getStatusHistory, searchFlow } from '../../src/nifi/reads.js';
import { useResources } from '../support/cleanup.js';
import { clientFor, failureOf } from '../support/client.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();

describe('what kind of NiFi it is', () => {
	it.each([['1.28.0', 1], ['2.2.0', 2], ['2.0.0-M4', 2]])('version %s has major version %i', async (version, majorVersion) => {
		const nifi = await resources.nifi({ version, timezone: 'IST' });
		expect(await getInfo(clientFor(nifi))).toEqual({ version, majorVersion, timezone: 'IST' });
	});

	it('tells a standalone NiFi from a cluster, and counts missing nodes', async () => {
		const alone = await resources.nifi();
		expect(await getCluster(clientFor(alone))).toEqual({ clustered: false, connectedNodes: 0, totalNodes: 0 });
		const cluster = await resources.nifi({ nodes: ['node1', 'node2', 'node3'], connectedNodes: 2 });
		expect(await getCluster(clientFor(cluster))).toEqual({ clustered: true, connectedNodes: 2, totalNodes: 3 });
	});
});

describe('the flow', () => {
	it('is read group by group, with paths, ports and queues', async () => {
		const nifi = await resources.nifi();
		const sample = addSampleFlow(nifi);
		const root = await getGroupFlow(clientFor(nifi), 'root');
		expect(root).toMatchObject({ id: nifi.flow.rootId, name: 'NiFi Flow', parentId: null });
		expect(root.groups.map(group => group.name)).toEqual(['Ingest', 'Deliver', 'Billing']);
		expect(root.groups[2]).toMatchObject({ running: 2, invalid: 1, version: { flowName: 'billing', version: '3', state: 'STALE' } });
		expect(root.connections).toMatchObject([{ name: 'orders', queuedCount: 100, percentUsed: 100, source: { name: 'orders', type: 'OUTPUT_PORT' }, destination: { name: 'in', type: 'INPUT_PORT' } }]);

		const deliver = await getGroupFlow(clientFor(nifi), sample.deliverId);
		expect(deliver.path.map(crumb => crumb.name)).toEqual(['NiFi Flow', 'Deliver']);
		expect(deliver.processors.map(processor => [processor.name, processor.type])).toEqual([['Slow enrich', 'InvokeHTTP'], ['Audit log', 'LogAttribute']]);
		expect(deliver.connections[1]).toMatchObject({ name: 'Response', loadBalance: { strategy: 'ROUND_ROBIN' } });
	});

	it('of an unknown group is reported in the words of NiFi', async () => {
		const nifi = await resources.nifi();
		expect(await failureOf(getGroupFlow(clientFor(nifi), 'nope'))).toMatchObject({ kind: 'not-found', message: "Unable to find process group with id 'nope'." });
	});

	it('has totals for the whole NiFi', async () => {
		const nifi = await resources.nifi();
		addSampleFlow(nifi);
		expect(await getFlowStatus(clientFor(nifi))).toEqual({ activeThreads: 3, queuedCount: 150, queuedBytes: 153_600, running: 8, stopped: 0, invalid: 1, disabled: 0 });
	});
});

describe('details', () => {
	it('include the history of a processor, per node on a cluster', async () => {
		const nifi = await resources.nifi({ nodes: ['node1', 'node2'] });
		const { slowId } = addSampleFlow(nifi);
		const history = await getStatusHistory(clientFor(nifi), slowId);
		expect(history.total).toHaveLength(10);
		expect(history.nodes.map(node => [node.address, node.points.length])).toEqual([['node1', 10], ['node2', 10]]);
	});

	it('include messages, for everything or for one component', async () => {
		const nifi = await resources.nifi();
		const { failingId } = addSampleFlow(nifi);
		const client = clientFor(nifi);
		expect(await getBulletins(client, { limit: 10 })).toHaveLength(2);
		expect(await getBulletins(client, { limit: 10, sourceId: failingId })).toMatchObject([{ level: 'ERROR', sourceName: 'Write invoice' }]);
	});

	it('include controller services and who uses them', async () => {
		const nifi = await resources.nifi();
		const { deliverId } = addSampleFlow(nifi);
		nifi.flow.addService({ name: 'Hidden', readable: true, groupId: deliverId, validationErrors: ['URL is required'] });
		const services = await getControllerServices(clientFor(nifi), 'root', { includeAncestors: true, includeDescendants: true });
		expect(services).toMatchObject([
			{ name: 'Orders database', type: 'DBCPConnectionPool', state: 'ENABLED', usedBy: [{ name: 'Tag order', state: 'RUNNING' }] },
			{ name: 'Hidden', state: 'DISABLED', validationErrors: ['URL is required'] },
		]);
		expect(await getControllerServices(clientFor(nifi), 'root', { includeAncestors: true, includeDescendants: false })).toHaveLength(1);
	});

	it('include search results of every kind, with the group they are in', async () => {
		const nifi = await resources.nifi();
		addSampleFlow(nifi);
		const hits = await searchFlow(clientFor(nifi), 'order');
		expect(hits.map(hit => [hit.kind, hit.name, hit.groupName])).toEqual([
			['PROCESSOR', 'Generate orders', 'Ingest'], ['PROCESSOR', 'Tag order', 'Ingest'], ['PROCESSOR', 'Slow enrich', 'Deliver'],
			['OUTPUT_PORT', 'orders', 'Ingest'], ['CONTROLLER_SERVICE', 'Orders database', 'NiFi Flow'], ['CONNECTION', 'orders', 'NiFi Flow'],
		]);
	});

	it('survive an answer that leaves everything out', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /./, status: 200, body: '{}', contentType: 'application/json' });
		const client = clientFor(nifi);
		expect(await getInfo(client)).toEqual({ version: 'unknown', majorVersion: 1, timezone: 'UTC' });
		expect(await getCluster(client)).toMatchObject({ clustered: false });
		expect(await getFlowStatus(client)).toMatchObject({ running: 0 });
		expect(await searchFlow(client, 'x')).toEqual([]);
		expect(await getBulletins(client, { limit: 1 })).toEqual([]);
		expect(await getControllerServices(client, 'root', { includeAncestors: true, includeDescendants: true })).toEqual([]);
	});

	it('send names with special characters safely in the address', async () => {
		const nifi = await resources.nifi();
		await searchFlow(clientFor(nifi), 'a&b=c/ü?');
		expect(nifi.requests.at(-1)?.query).toEqual({ q: 'a&b=c/ü?' });
	});
});
