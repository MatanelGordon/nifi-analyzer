/**
 * A small flow with the usual problems: a slow step that blocks the ones before it, a
 * processor that was never set up and one that fails.
 *
 *   Ingest:  Generate orders -> Tag order -> [orders]
 *   Deliver: [in] -> Slow enrich -> Audit log
 *   Billing: Call billing API (invalid), Billing tick -> Write invoice (errors)
 */
import type { FakeNiFi } from './fake-nifi.js';

export const SAMPLE_NOW = Date.UTC(2026, 11, 14, 19, 55, 14);
const MINUTE_MS = 60_000;
const WINDOW_NANOS = 5 * 60 * 1e9;

export type SampleFlow = ReturnType<typeof addSampleFlow>;

export function addSampleFlow(nifi: FakeNiFi) {
	const { flow } = nifi;
	const ingest = flow.addGroup({ name: 'Ingest' });
	const deliver = flow.addGroup({ name: 'Deliver', x: 600, comments: 'Sends orders out' });
	const billing = flow.addGroup({ name: 'Billing', y: 400, versionControl: { flowName: 'billing', version: 3, state: 'STALE' } });

	const generate = flow.addProcessor({ groupId: ingest.id, name: 'Generate orders', type: 'org.apache.nifi.processors.standard.GenerateFlowFile', state: 'RUNNING' });
	const tag = flow.addProcessor({ groupId: ingest.id, name: 'Tag order', state: 'RUNNING', y: 250 });
	const ordersOut = flow.addPort({ groupId: ingest.id, name: 'orders', kind: 'OUTPUT_PORT', state: 'RUNNING', y: 500 });

	const ordersIn = flow.addPort({ groupId: deliver.id, name: 'in', kind: 'INPUT_PORT', state: 'RUNNING' });
	const slow = flow.addProcessor({
		groupId: deliver.id, name: 'Slow enrich', type: 'org.apache.nifi.processors.standard.InvokeHTTP', state: 'RUNNING', y: 250,
		relationships: [{ name: 'Response' }, { name: 'Failure', autoTerminate: true }],
		config: {
			properties: { 'HTTP URL': 'http://enrich.example/orders', 'Request Password': null, 'HTTP Method': null },
			descriptors: {
				'HTTP URL': { name: 'HTTP URL', sensitive: false }, 'HTTP Method': { name: 'HTTP Method', defaultValue: 'GET', sensitive: false },
				'Request Password': { name: 'Request Password', sensitive: true },
			},
		},
	});
	const audit = flow.addProcessor({ groupId: deliver.id, name: 'Audit log', type: 'org.apache.nifi.processors.standard.LogAttribute', state: 'RUNNING', y: 500, relationships: [{ name: 'success', autoTerminate: true }] });

	const invalid = flow.addProcessor({
		groupId: billing.id, name: 'Call billing API', type: 'org.apache.nifi.processors.standard.InvokeHTTP',
		validationErrors: ["'HTTP URL' is invalid because HTTP URL is required", "'Relationship Response' is invalid because it is not connected"],
	});
	const tick = flow.addProcessor({ groupId: billing.id, name: 'Billing tick', type: 'org.apache.nifi.processors.standard.GenerateFlowFile', state: 'RUNNING' });
	const failing = flow.addProcessor({ groupId: billing.id, name: 'Write invoice', type: 'org.apache.nifi.processors.standard.PutFile', state: 'RUNNING' });

	flow.addConnection({ sourceId: generate.id, destinationId: tag.id, relationships: ['success'] });
	flow.addConnection({ sourceId: tag.id, destinationId: ordersOut.id, relationships: ['success'] });
	const between = flow.addConnection({ sourceId: ordersOut.id, destinationId: ordersIn.id, groupId: flow.rootId, name: 'orders', queued: 100, queuedBytes: 102_400, percentCount: 100 });
	const toSlow = flow.addConnection({ sourceId: ordersIn.id, destinationId: slow.id, name: 'to enrich', queued: 50, queuedBytes: 51_200, percentCount: 100 });
	flow.addConnection({ sourceId: slow.id, destinationId: audit.id, relationships: ['Response'], loadBalanceStrategy: 'ROUND_ROBIN' });
	flow.addConnection({ sourceId: tick.id, destinationId: failing.id, relationships: ['success'] });
	const service = flow.addService({ name: 'Orders database', usedBy: [{ id: tag.id, name: 'Tag order', state: 'RUNNING' }], state: 'ENABLED' });

	for (const { id } of [generate, tag, audit, tick, failing]) nifi.setHistory(id, historyOf(nifi, { taskNanos: 1e9, taskCount: 500, inputCount: 2500, averageLineageDuration: 40 }));
	nifi.setHistory(slow.id, historyOf(nifi, { taskNanos: WINDOW_NANOS * 0.95, taskCount: 285, inputCount: 285, averageLineageDuration: 130_000 }));

	nifi.setBulletins([
		{ sourceId: failing.id, sourceName: 'Write invoice', groupId: billing.id, message: `PutFile[id=${failing.id}] Failed to write to /proc/not-writable`, nodeAddress: nifi.nodes[0]?.address ?? '' },
		{ sourceId: 'another-flow', sourceName: 'Elsewhere', groupId: 'another-group', message: 'Not part of this flow' },
	]);

	nifi.registry.set([{
		id: 'registry-1', name: 'Shared registry',
		buckets: [{
			id: 'bucket-1', name: 'shared-flows',
			flows: [{
				id: 'flow-1', name: 'audit-trail', description: 'Logs every event',
				versions: [
					{ version: 1, timestamp: SAMPLE_NOW - 2 * 86_400_000, comments: 'First version', processors: ['Log event'], inputPorts: ['events'] },
					{ version: 2, timestamp: SAMPLE_NOW - 86_400_000, comments: 'Also counts', processors: ['Log event', 'Count event'], inputPorts: ['events'], outputPorts: ['done'] },
				],
			}],
		}],
	}]);

	return {
		ingestId: ingest.id, deliverId: deliver.id, billingId: billing.id, generateId: generate.id, tagId: tag.id, slowId: slow.id, auditId: audit.id,
		invalidId: invalid.id, tickId: tick.id, failingId: failing.id, ordersOutId: ordersOut.id, ordersInId: ordersIn.id, serviceId: service.id,
		betweenId: between.id, toSlowId: toSlow.id,
	};
}

/** Ten minutes of history, one reading a minute. On a cluster the nodes share the work evenly. */
function historyOf(nifi: FakeNiFi, totals: Readonly<Record<string, number>>): object {
	const snapshots = (share: number) => Array.from({ length: 10 }, (_, i) => ({
		timestamp: SAMPLE_NOW - (9 - i) * MINUTE_MS,
		statusMetrics: Object.fromEntries(Object.entries(totals).map(([name, value]) => [name, name.startsWith('average') ? value : value / share])),
	}));
	return {
		aggregateSnapshots: snapshots(1),
		nodeSnapshots: nifi.nodes.map(node => ({ nodeId: node.id, address: node.address, apiPort: node.apiPort, statusSnapshots: snapshots(nifi.nodes.length) })),
	};
}
