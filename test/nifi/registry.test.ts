import { describe, expect, it } from 'vitest';
import { listBuckets, listFlows, listFlowVersions, listRegistryClients } from '../../src/nifi/registry.js';
import { useResources } from '../support/cleanup.js';
import { clientFor } from '../support/client.js';
import { addSampleFlow, SAMPLE_NOW } from '../support/sample-flow.js';

const resources = useResources();

describe('NiFi Registry', () => {
	// NiFi 1 and 2 name the same part of the answer differently.
	it.each(['1.28.0', '2.2.0'])('can be browsed down to the versions of a flow on NiFi %s', async version => {
		const nifi = await resources.nifi({ version });
		addSampleFlow(nifi);
		const client = clientFor(nifi);
		expect(await listRegistryClients(client)).toEqual([{ id: 'registry-1', name: 'Shared registry', type: 'NifiRegistryFlowRegistryClient' }]);
		expect(await listBuckets(client, 'registry-1')).toEqual([{ id: 'bucket-1', name: 'shared-flows' }]);
		expect(await listFlows(client, 'registry-1', 'bucket-1')).toEqual([{ id: 'flow-1', name: 'audit-trail', description: 'Logs every event' }]);
		expect((await listFlowVersions(client, 'registry-1', 'bucket-1', 'flow-1')).map(v => v.version)).toEqual([2, 1]);
	});

	it('puts the newest version first when versions are commit ids of a Git repository', async () => {
		const nifi = await resources.nifi({ version: '2.2.0' });
		const versions = [{ version: 'ffaa01', timestamp: SAMPLE_NOW - 10 }, { version: '0b1c2d', timestamp: SAMPLE_NOW }];
		nifi.registry.set([{ id: 'r', name: 'Git', buckets: [{ id: 'team/a b', name: 'team', flows: [{ id: 'f', name: 'flow', versions }] }] }]);
		expect((await listFlowVersions(clientFor(nifi), 'r', 'team/a b', 'f')).map(v => v.version)).toEqual(['0b1c2d', 'ffaa01']);
	});

	it('is empty when none is connected', async () => {
		expect(await listRegistryClients(clientFor(await resources.nifi()))).toEqual([]);
	});

	it('leaves out what the answer does not describe', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /buckets$/, body: JSON.stringify({ buckets: [{ id: 'b', permissions: { canRead: false } }] }), contentType: 'application/json' });
		nifi.fail({ path: /flows$/, body: JSON.stringify({ versionedFlows: [{}, { versionedFlow: { flowId: 'f' } }] }), contentType: 'application/json' });
		nifi.fail({ path: /versions$/, body: JSON.stringify({ versionedFlowSnapshotMetadataSet: [{}, { versionedFlowSnapshotMetadata: { version: 1 } }] }), contentType: 'application/json' });
		const client = clientFor(nifi);
		expect(await listBuckets(client, 'r')).toEqual([{ id: 'b', name: 'No permission to view' }]);
		expect(await listFlows(client, 'r', 'b')).toEqual([{ id: 'f', name: 'f', description: '' }]);
		expect(await listFlowVersions(client, 'r', 'b', 'f')).toEqual([{ version: 1, createdAt: 0, author: '', comments: '' }]);
	});
});
