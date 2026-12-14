import { describe, expect, it } from 'vitest';
import { readReport } from '../../src/analysis/report.js';
import { useResources } from '../support/cleanup.js';
import { clientFor, LOGIN } from '../support/client.js';
import { collectInto } from '../support/collecting.js';
import { rows } from '../support/database.js';
import { addSampleFlow, SAMPLE_NOW } from '../support/sample-flow.js';

const resources = useResources();
const HOUR_MS = 3_600_000;

describe('an analysis of a whole flow', () => {
	it('reads every group, processor and connection at every level', async () => {
		const nifi = await resources.nifi();
		const sample = addSampleFlow(nifi);
		const inner = nifi.flow.addGroup({ name: 'Retries', groupId: sample.deliverId });
		nifi.flow.addProcessor({ name: 'Wait', groupId: inner.id });
		const { filePath, summary, steps, messages } = await collectInto(resources.tempDir(), clientFor(nifi));

		expect(summary).toEqual({ groupName: 'NiFi Flow', groups: 5, processors: 8, connections: 6, events: 0, issues: 0 });
		expect(steps).toEqual(['connect', 'groups', 'metrics', 'bulletins', 'provenance', 'finish']);
		expect(messages.map(message => message.text)).toEqual(['Connected to NiFi 1.28.0', 'Found 8 processors in 5 process groups']);
		expect(rows(filePath, 'SELECT path, depth FROM process_groups ORDER BY path')).toEqual([
			{ path: 'NiFi Flow', depth: 0 }, { path: 'NiFi Flow / Billing', depth: 1 }, { path: 'NiFi Flow / Deliver', depth: 1 },
			{ path: 'NiFi Flow / Deliver / Retries', depth: 2 }, { path: 'NiFi Flow / Ingest', depth: 1 },
		]);
		expect(rows(filePath, 'SELECT comments, version_flow_name, version FROM process_groups WHERE name IN (\'Deliver\', \'Billing\') ORDER BY name')).toEqual([
			{ comments: null, version_flow_name: 'billing', version: '3' }, { comments: 'Sends orders out', version_flow_name: null, version: null },
		]);
	});

	it('finds the problems of the sample flow, the blocked queue first at the step that causes it', async () => {
		const nifi = await resources.nifi({ nodes: ['node1', 'node2'] });
		const sample = addSampleFlow(nifi);
		// On two nodes it has twice the time, so it needs twice the work to be overloaded.
		nifi.setHistory(sample.slowId, { aggregateSnapshots: [{ timestamp: SAMPLE_NOW, statusMetrics: { taskNanos: 2 * 5 * 60 * 1e9 * 0.95, taskCount: 570, averageLineageDuration: 130_000 } }], nodeSnapshots: [] });
		const { filePath } = await collectInto(resources.tempDir(), clientFor(nifi));
		const { findings, info, issues } = readReport(filePath);
		expect(findings.map(finding => [finding.kind, finding.component.name])).toEqual([
			['back-pressure', 'Slow enrich'], ['overloaded', 'Slow enrich'], ['errors', 'Write invoice'], ['invalid', 'Call billing API'],
			['queue-wait', 'Slow enrich'],
		]);
		expect(findings[0]).toMatchObject({ component: { groupPath: 'NiFi Flow / Deliver' }, connectionId: sample.toSlowId, detail: expect.stringContaining('“in”, “orders”') });
		expect(info).toMatchObject({ nifi_url: nifi.url, clustered: 'true', nodes_connected: '2', nodes_total: '2', group_name: 'NiFi Flow', provenance_events_per_processor: '100' });
		expect(Date.parse(info.finished_at ?? '')).toBeGreaterThanOrEqual(Date.parse(info.started_at ?? ''));
		expect(issues).toEqual([]);
	});

	it('never writes a secret to the database', async () => {
		const nifi = await resources.nifi();
		nifi.flow.addProcessor({
			name: 'Login', config: { properties: { Password: 'hunter2' }, descriptors: { Password: { name: 'Password', sensitive: true } } },
		});
		const { filePath } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(rows(filePath, 'SELECT value FROM processors_properties')).toEqual([{ value: 'SENSITIVE VALUE' }]);
	});

	it('keeps messages of this flow and leaves out those of others', async () => {
		const nifi = await resources.nifi();
		const { failingId } = addSampleFlow(nifi);
		nifi.setBulletins([
			{ sourceId: failingId, sourceName: 'Write invoice', groupId: nifi.flow.rootId, message: 'ours' },
			{ sourceId: 'x', sourceName: 'x', groupId: 'another-group', message: 'theirs' },
			{ sourceId: 'task', sourceName: 'Reporting task', groupId: null, message: 'of NiFi itself' },
		]);
		const { filePath } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(rows(filePath, 'SELECT message FROM bulletins ORDER BY id')).toEqual([{ message: 'ours' }, { message: 'of NiFi itself' }]);
	});
});

describe('an analysis of one group', () => {
	it('contains that group and what is in it, with the path from the top', async () => {
		const nifi = await resources.nifi();
		const sample = addSampleFlow(nifi);
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { groupId: sample.deliverId });
		expect(summary).toMatchObject({ groupName: 'Deliver', groups: 1, processors: 2, connections: 2 });
		expect(rows(filePath, 'SELECT path FROM process_groups')).toEqual([{ path: 'NiFi Flow / Deliver' }]);
	});

	it('works when the group is empty', async () => {
		const nifi = await resources.nifi();
		const { summary, filePath } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(summary).toEqual({ groupName: 'NiFi Flow', groups: 1, processors: 0, connections: 0, events: 0, issues: 0 });
		expect(readReport(filePath)).toMatchObject({ findings: [], processors: [], queues: [], issues: [] });
	});

	it('works when there are only groups and no processors', async () => {
		const nifi = await resources.nifi();
		nifi.flow.addGroup({ name: 'Empty' });
		expect((await collectInto(resources.tempDir(), clientFor(nifi))).summary).toMatchObject({ groups: 2, processors: 0, issues: 0 });
	});
});

describe('provenance', () => {
	it('is collected per processor, up to the limit', async () => {
		const nifi = await resources.nifi();
		const { generateId, tagId } = addSampleFlow(nifi);
		for (const componentId of [generateId, tagId]) {
			nifi.provenance.add(...Array.from({ length: 5 }, (_, i) => ({ eventId: (componentId === tagId ? 100 : 0) + i + 1, time: SAMPLE_NOW + i, componentId })));
		}
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 3 });
		expect(summary.events).toBe(6);
		expect(rows(filePath, 'SELECT p.name, COUNT(*) AS events FROM provenance_events e JOIN processors_info p ON p.id = e.processor_id GROUP BY p.id ORDER BY p.name'))
			.toEqual([{ name: 'Generate orders', events: 3 }, { name: 'Tag order', events: 3 }]);
	});

	it('can be left out, and is then not asked for at all', async () => {
		const nifi = await resources.nifi();
		addSampleFlow(nifi);
		const { steps } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 0 });
		expect(steps).not.toContain('provenance');
		expect(nifi.count('POST', /provenance/)).toBe(0);
	});

	it('can be limited to the last hours', async () => {
		const nifi = await resources.nifi();
		const { id } = nifi.flow.addProcessor({ name: 'Generate' });
		nifi.provenance.add({ eventId: 1, time: Date.now() - 3 * HOUR_MS, componentId: id }, { eventId: 2, time: Date.now() - HOUR_MS, componentId: id });
		const { filePath } = await collectInto(resources.tempDir(), clientFor(nifi), { sinceHours: 2 });
		expect(rows(filePath, 'SELECT nifi_event_id FROM provenance_events')).toEqual([{ nifi_event_id: 2 }]);
	});

	it('stops at a total, so that a large flow cannot fill the disk, and says so once', async () => {
		const nifi = await resources.nifi();
		const ids = Array.from({ length: 6 }, (_, i) => nifi.flow.addProcessor({ name: `P${i}` }).id);
		nifi.provenance.add(...ids.flatMap((componentId, p) => Array.from({ length: 10 }, (_, i) => ({ eventId: p * 10 + i + 1, time: SAMPLE_NOW + i, componentId }))));
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { maxEventsTotal: 15 });
		expect(summary.events).toBeLessThan(60);
		const issues = rows<{ message: string }>(filePath, 'SELECT message FROM collection_issues');
		expect(issues).toHaveLength(1);
		expect(issues[0]?.message).toContain('to protect the disk');
	});
});

describe('versions and logins', () => {
	it('gives the same result on NiFi 2', async () => {
		const nifi = await resources.nifi({ version: '2.2.0' });
		addSampleFlow(nifi);
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(summary).toMatchObject({ groups: 4, processors: 7, issues: 0 });
		expect(readReport(filePath).info.nifi_version).toBe('2.2.0');
	});

	it('goes on when the token expires in the middle', async () => {
		const nifi = await resources.nifi({ login: LOGIN });
		addSampleFlow(nifi);
		// The second group is answered by a node that does not know the token.
		nifi.fail({ path: /^\/flow\/process-groups\/(?!root)/, times: 1, status: 401, body: 'Unauthorized' });
		const { summary } = await collectInto(resources.tempDir(), clientFor(nifi, LOGIN));
		expect(summary).toMatchObject({ groups: 4, processors: 7, issues: 0 });
		expect(nifi.logins).toBe(2);
	});
});
