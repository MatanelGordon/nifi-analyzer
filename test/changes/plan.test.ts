import { describe, expect, it } from 'vitest';
import { planSteps } from '../../src/changes/plan.js';
import { useResources } from '../support/cleanup.js';
import { carryOut, preview, steps as parsed } from '../support/changes.js';
import { clientFor, failureOf } from '../support/client.js';
import type { FakeNiFi } from '../support/fake-nifi.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();

async function sample() {
	const nifi = await resources.nifi();
	return { nifi, client: clientFor(nifi), ids: addSampleFlow(nifi) };
}
const groupCalled = (nifi: FakeNiFi, name: string) => [...nifi.flow.groups.values()].find(group => group.name === name);
const portCalled = (nifi: FakeNiFi, name: string) => [...nifi.flow.ports.values()].find(port => port.name === name);

describe('creating a process group', () => {
	it('places it on the named canvas, next to the others', async () => {
		const { nifi, client, ids } = await sample();
		const step = { do: 'create_group', name: 'Archive', parent: 'Deliver' };
		expect(await preview(client, step)).toEqual({ summaries: ['Create process group “Archive” in process group “Deliver” in NiFi Flow'], warnings: [] });
		expect(nifi.changes).toEqual([]);

		const { state, steps } = await carryOut(client, step);
		const created = groupCalled(nifi, 'Archive');
		expect(state).toBe('done');
		expect(created?.groupId).toBe(ids.deliverId);
		expect(steps[0]?.result).toBe(`Created process group “Archive” in NiFi Flow / Deliver, id ${created?.id}`);
	});

	it('goes to the top level unless told otherwise, and warns about a taken name', async () => {
		const { nifi, client } = await sample();
		expect(await preview(client, { do: 'create_group', name: 'deliver' })).toEqual({
			summaries: ['Create process group “deliver” in process group “NiFi Flow”'], warnings: ['There already is a group called “deliver” there.'],
		});
		await carryOut(client, { do: 'create_group', name: 'deliver' });
		expect(groupCalled(nifi, 'deliver')?.groupId).toBe(nifi.flow.rootId);
	});
});

describe('creating a port', () => {
	it.each([['input', 'INPUT_PORT'], ['output', 'OUTPUT_PORT']])('makes an %s port', async (direction, kind) => {
		const { nifi, client, ids } = await sample();
		const { steps } = await carryOut(client, { do: 'create_port', direction, name: 'returns', group: 'Ingest' });
		expect(steps[0]?.summary).toBe(`Create ${direction} port “returns” in process group “Ingest” in NiFi Flow`);
		expect(portCalled(nifi, 'returns')).toMatchObject({ kind, groupId: ids.ingestId });
	});

	it('is refused when that port is there already, but an input may be called like an output', async () => {
		const { client } = await sample();
		const error = await failureOf(preview(client, { do: 'create_port', direction: 'output', name: 'Orders', group: 'Ingest' }));
		expect(error.message).toBe('There already is an output port called “Orders” in process group “Ingest” in NiFi Flow.');
		expect((await preview(client, { do: 'create_port', direction: 'input', name: 'orders', group: 'Ingest' })).summaries).toHaveLength(1);
	});
});

describe('a plan of several steps', () => {
	const PLAN = [
		{ do: 'create_group', as: 'archive', name: 'Archive' },
		{ do: 'create_port', as: 'door', direction: 'input', name: 'events', group: '$archive' },
		{ do: 'create_group', as: 'inner', name: 'Cold storage', parent: '$archive' },
		{ do: 'connect', from: 'Ingest', to: '$archive', from_port: 'orders', to_port: 'events' },
	] as const;

	it('lets later steps use what earlier ones create', async () => {
		const { nifi, client, ids } = await sample();
		expect((await preview(client, ...PLAN)).summaries).toEqual([
			'Create process group “Archive” in process group “NiFi Flow”',
			'Create input port “events” in the new “Archive”',
			'Create process group “Cold storage” in the new “Archive”',
			'Connect group “Ingest” (output port “orders”) to the new “Archive” (port “events”) in NiFi Flow',
		]);

		const { state, steps } = await carryOut(client, ...PLAN);
		expect(steps.map(step => step.state)).toEqual(['done', 'done', 'done', 'done']);
		expect(state).toBe('done');
		const archive = groupCalled(nifi, 'Archive');
		expect(groupCalled(nifi, 'Cold storage')?.groupId).toBe(archive?.id);
		expect([...nifi.flow.connections.values()].at(-1)).toMatchObject({ sourceId: ids.ordersOutId, destinationId: portCalled(nifi, 'events')?.id, groupId: nifi.flow.rootId });
	});

	it('can change the state of what it created', async () => {
		const { nifi, client } = await sample();
		const { steps } = await carryOut(client, { do: 'import_flow', as: 'audit', flow: 'audit-trail' }, { do: 'set_state', component: '$audit', action: 'start' });
		expect(steps[1]).toMatchObject({ summary: 'Start everything in the new “audit-trail”', warnings: ['What the flow contains is only known after the import.'], state: 'done' });
		const audit = groupCalled(nifi, 'audit-trail');
		expect([...nifi.flow.processors.values()].filter(p => p.groupId === audit?.id).map(p => p.state)).toEqual(['RUNNING', 'RUNNING']);
	});

	it('tells everything that will be connected and created, also when one end is new', async () => {
		const { client } = await sample();
		const archive = { do: 'create_group', as: 'archive', name: 'Archive' };
		const connect = async (step: object, ...before: readonly object[]) => (await preview(client, archive, ...before, { do: 'connect', to: '$archive', ...step })).summaries.at(-1);
		expect(await connect({ from: 'Ingest', to_port: 'events', create_missing_ports: true }))
			.toBe('Connect group “Ingest” (output port “orders”) to the new “Archive” (port “events”, created if it is missing) in NiFi Flow');
		expect(await connect({ from: 'Deliver', from_port: 'late', create_missing_ports: true })).toContain('Connect group “Deliver” (new output port “late”) to');
		expect(await connect({ from: 'Deliver' }, { do: 'create_port', direction: 'output', name: 'late', group: 'Deliver' })).toBe('Connect process group “Deliver” in NiFi Flow to the new “Archive”');
		expect((await failureOf(connect({ from: 'Deliver' }))).message).toContain('has no output port');
		// The relationship nobody named is chosen now, so that it can be approved.
		const { summaries } = await preview(client, { do: 'create_port', as: 'out', direction: 'output', name: 'late', group: 'Deliver' }, { do: 'connect', from: 'Audit log', to: '$out' });
		expect(summaries[1]).toBe('Connect “Audit log” to the new “late” for “success” in NiFi Flow / Deliver');
	});

	it('that starts a group says that new components are part of it', async () => {
		const { nifi, client, ids } = await sample();
		nifi.flow.addProcessor({ groupId: ids.deliverId, name: 'Waiting' });
		const start = { do: 'set_state', component: 'Deliver', action: 'start' };
		expect(await preview(client, start)).toEqual({ summaries: ['Start everything in process group “Deliver” in NiFi Flow: 1 component'], warnings: [] });
		expect((await preview(client, { do: 'import_flow', flow: 'audit-trail', parent: 'Deliver' }, start)).warnings).toEqual(['This includes what the steps before it add to the group.']);
	});

	it('is refused as a whole when one step cannot work, naming that step', async () => {
		const { nifi, client } = await sample();
		const good = { do: 'create_group', as: 'a', name: 'A' };
		const reason = async (...steps: readonly object[]) => (await failureOf(preview(client, ...steps))).message;
		expect(await reason(good, { do: 'set_state', component: 'Nowhere', action: 'stop' })).toMatch(/^Step 2: There is no .*“Nowhere”/);
		expect(await reason(good, { do: 'create_group', name: 'B', parent: '$b' })).toBe('Step 2: No earlier step creates “$b”.');
		expect(await reason({ do: 'create_group', name: 'B', parent: '$a' }, good)).toBe('Step 1: No earlier step creates “$a”.');
		expect(await reason(good, { ...good, name: 'C' })).toBe('Step 2: the label “a” is used twice.');
		expect(await reason({ do: 'set_state', component: 'Nowhere', action: 'stop' })).toMatch(/^There is no/);
		expect(nifi.changes).toEqual([]);
	});

	it('that fails half-way says what was done, what failed and what was not tried', async () => {
		const { nifi, client } = await sample();
		nifi.fail({ method: 'POST', path: /input-ports$/, status: 403, body: 'Unable to create Input Port. Contact the system administrator.' });
		const change = await carryOut(client, ...PLAN);
		expect(change.steps.map(step => step.state)).toEqual(['done', 'failed', 'skipped', 'skipped']);
		expect(change).toMatchObject({ state: 'failed', error: expect.stringContaining('Unable to create Input Port') });
		expect(change.steps[0]?.result).toContain(groupCalled(nifi, 'Archive')?.id);
		expect(change.steps[1]?.result).toBe(change.error);
		expect(nifi.changes).toHaveLength(2);
	});

	it.each([
		['the connection was cut', { reset: true }, true], ['a proxy gave up', { status: 504, body: 'Gateway timeout' }, true],
		['NiFi refused', { status: 409, body: 'Not now.' }, false],
	])('says when it may have worked although %s', async (_, fault, expected) => {
		const { nifi, client } = await sample();
		nifi.fail({ method: 'POST', path: /process-groups$/, ...fault });
		expect((await carryOut(client, { do: 'create_group', name: 'A' })).error?.includes('may have made this change all the same')).toBe(expected);
	});

	it('does not repeat a change whose answer got lost', async () => {
		const { nifi, client } = await sample();
		nifi.fail({ method: 'POST', path: /process-groups$/, times: 1, status: 503, body: 'busy' });
		expect((await carryOut(client, ...PLAN)).state).toBe('failed');
		expect(nifi.count('POST', /process-groups$/)).toBe(1);
	});

	it('sticks to the components that were approved, also when another gets the same name meanwhile', async () => {
		const { nifi, client, ids } = await sample();
		const [step] = await planSteps(client, [{ do: 'set_state', component: 'Slow enrich', action: 'stop' }]);
		const { id } = nifi.flow.addProcessor({ name: 'Slow enrich', state: 'RUNNING' });
		await step?.run(new Map());
		expect([ids.slowId, id].map(it => nifi.flow.processors.get(it)?.state)).toEqual(['STOPPED', 'RUNNING']);
	});

	it('never connects to another port than the one in the approved text', async () => {
		const { nifi, client, ids } = await sample();
		const [step] = await planSteps(client, parsed({ do: 'connect', from: 'Ingest', to: 'Deliver' }));
		expect(step?.summary).toContain('(input port “in”)');
		nifi.flow.ports.delete(ids.ordersInId);
		const other = nifi.flow.addPort({ groupId: ids.deliverId, name: 'delete these', kind: 'INPUT_PORT' });
		await step?.run(new Map()).catch(() => undefined);
		expect([...nifi.flow.connections.values()].map(connection => connection.destinationId)).not.toContain(other.id);
	});

	it.each([
		['stop a processor and start it again', [['Slow enrich', 'stop'], ['Slow enrich', 'start']]],
		['enable a processor and start it', [['Off', 'enable'], ['Off', 'start']]],
		['stop a group and disable a service it uses', [['Ingest', 'stop'], ['Orders database', 'disable']]],
	])('can %s', async (_, actions) => {
		const { nifi, client } = await sample();
		nifi.flow.addProcessor({ name: 'Off', state: 'DISABLED' });
		expect((await preview(client, ...actions.map(([component, action]) => ({ do: 'set_state', component, action })))).summaries).toHaveLength(2);
	});
});
