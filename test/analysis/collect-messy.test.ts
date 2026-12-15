import { describe, expect, it } from 'vitest';
import { useResources } from '../support/cleanup.js';
import { clientFor } from '../support/client.js';
import { collectInto } from '../support/collecting.js';
import { rows } from '../support/database.js';
import type { FakeNiFi } from '../support/fake-nifi.js';

const resources = useResources();

type Entity = Readonly<Record<string, unknown>>;
type Flow = Readonly<Record<string, readonly Entity[]>>;

/** Changes what the answer for one group lists. */
function changeFlow(nifi: FakeNiFi, groupId: string, change: (flow: Flow) => Flow): void {
	nifi.garble((body, { path }) => {
		if (!path.endsWith(`/flow/process-groups/${groupId}`)) return body;
		const { processGroupFlow } = body as { processGroupFlow: { flow: Flow } };
		return { processGroupFlow: { ...processGroupFlow, flow: { ...processGroupFlow.flow, ...change(processGroupFlow.flow) } } };
	});
}

const issuesOf = (filePath: string) => rows<{ component: string; message: string }>(filePath, 'SELECT component_name AS component, message FROM collection_issues ORDER BY id');

describe('a flow that is changed while it is read', () => {
	it('keeps a processor that is on its way to a group nobody has read', async () => {
		const nifi = await resources.nifi();
		const { id } = nifi.flow.addProcessor({ name: 'Moving' });
		changeFlow(nifi, 'root', ({ processors = [] }) => ({ processors: processors.map(entity => ({ ...entity, component: { ...entity.component as object, parentGroupId: 'new-group' } })) }));

		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 0 });
		expect(summary).toMatchObject({ processors: 1, issues: 0 });
		expect(rows(filePath, 'SELECT id, pg_id FROM processors_info')).toEqual([{ id, pg_id: nifi.flow.rootId }]);
	});

	it('counts a processor once that is listed in its old and in its new group', async () => {
		const nifi = await resources.nifi();
		const child = nifi.flow.addGroup({ name: 'Child' });
		nifi.flow.addProcessor({ name: 'Moved' });
		let moved: readonly Entity[] = [];
		nifi.garble((body, { path }) => {
			const { flow } = (body as { processGroupFlow?: { flow: Flow } }).processGroupFlow ?? {};
			if (path.endsWith('/root')) moved = flow?.processors ?? [];
			return path.endsWith(`/flow/process-groups/${child.id}`) ? { processGroupFlow: { id: child.id, flow: { processors: moved } } } : body;
		});

		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 0 });
		expect(summary).toMatchObject({ groups: 2, processors: 1, issues: 1 });
		expect(rows(filePath, 'SELECT pg_id FROM processors_info')).toEqual([{ pg_id: nifi.flow.rootId }]);
		expect(issuesOf(filePath)).toEqual([{ component: 'Moved', message: expect.stringContaining('moved while the flow was being read') }]);
	});

	it('counts a connection once that is listed in its old and in its new group', async () => {
		const nifi = await resources.nifi();
		const child = nifi.flow.addGroup({ name: 'Child' });
		const [a, b] = [nifi.flow.addProcessor({ name: 'A' }), nifi.flow.addProcessor({ name: 'B' })];
		nifi.flow.addConnection({ sourceId: a.id, destinationId: b.id, relationships: ['success'] });
		let moved: readonly Entity[] = [];
		nifi.garble((body, { path }) => {
			const { flow } = (body as { processGroupFlow?: { flow: Flow } }).processGroupFlow ?? {};
			if (path.endsWith('/root')) moved = flow?.connections ?? [];
			return path.endsWith(`/flow/process-groups/${child.id}`) ? { processGroupFlow: { id: child.id, flow: { connections: moved } } } : body;
		});

		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 0 });
		expect(summary).toMatchObject({ connections: 1 });
		expect(rows(filePath, 'SELECT COUNT(*) AS count FROM connections_info')).toEqual([{ count: 1 }]);
	});

	it('opens a group once that is listed twice', async () => {
		const nifi = await resources.nifi();
		const child = nifi.flow.addGroup({ name: 'Child' });
		changeFlow(nifi, 'root', ({ processGroups = [] }) => ({ processGroups: [...processGroups, ...processGroups] }));

		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 0 });
		expect(summary).toMatchObject({ groups: 2, issues: 1 });
		expect(nifi.count('GET', new RegExp(`process-groups/${child.id}$`))).toBe(1);
		expect(issuesOf(filePath)).toEqual([{ component: 'Child', message: 'NiFi listed this process group twice. It is counted once.' }]);
	});
});

describe('a processor with something odd in it', () => {
	it('keeps everything else, and its neighbours are complete', async () => {
		const nifi = await resources.nifi();
		nifi.flow.addProcessor({ name: 'Odd' });
		nifi.flow.addProcessor({ name: 'Healthy' });
		changeFlow(nifi, 'root', ({ processors = [] }) => ({
			processors: processors.map((entity, i) => i > 0 ? entity : {
				...entity, component: { ...entity.component as object, type: {}, validationErrors: null, config: { concurrentlySchedulableTaskCount: '4', comments: 7, properties: { A: 1, B: {} } } },
			}),
		}));

		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 0 });
		expect(summary).toMatchObject({ processors: 2, issues: 0 });
		expect(rows(filePath, `SELECT type, concurrent_tasks, comments FROM processors_info WHERE name = 'Odd'`)).toEqual([{ type: 'UpdateAttribute', concurrent_tasks: 4, comments: '7' }]);
		expect(rows(filePath, 'SELECT name, value FROM processors_properties ORDER BY name')).toEqual([{ name: 'A', value: '1' }, { name: 'B', value: null }]);
	});

	it('is left out only when it has no id, and the report says so', async () => {
		const nifi = await resources.nifi();
		nifi.flow.addProcessor({ name: 'Nameless' });
		changeFlow(nifi, 'root', ({ processors = [] }) => ({ processors: processors.map(({ component }) => ({ component: { ...component as object, id: null } })) }));

		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 0 });
		expect(summary).toMatchObject({ processors: 0, issues: 1 });
		expect(issuesOf(filePath)).toEqual([{ component: 'Nameless', message: 'NiFi sent a processor without an id, so it is left out.' }]);
	});
});

it('an event with something odd in it keeps the rest', async () => {
	const nifi = await resources.nifi();
	const processor = nifi.flow.addProcessor({ name: 'Generate' });
	nifi.provenance.add(
		{ eventId: 1, time: Date.now(), componentId: processor.id, extra: { attributes: null, parentUuids: null, childUuids: [null, 'child'] } },
		{ eventId: 2, time: Date.now() + 1, componentId: processor.id, extra: { attributes: [null, { name: 'a' }, { name: 'b', value: 2 }], eventDuration: 'unknown', details: {} } },
	);

	const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi));
	expect(summary).toMatchObject({ events: 2, issues: 0 });
	expect(rows(filePath, 'SELECT nifi_event_id, event_duration, details FROM provenance_events ORDER BY nifi_event_id')).toMatchObject([{ nifi_event_id: 1 }, { nifi_event_id: 2, event_duration: null, details: null }]);
	expect(rows(filePath, 'SELECT name, value FROM provenance_events_attributes ORDER BY name')).toEqual([{ name: 'a', value: '' }, { name: 'b', value: '2' }]);
	expect(rows(filePath, 'SELECT child_flowfile_uuid AS child FROM provenance_events_flowfile_relationships')).toEqual([{ child: 'child' }]);
});
