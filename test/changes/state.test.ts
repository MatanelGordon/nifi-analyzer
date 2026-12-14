import { describe, expect, it } from 'vitest';
import { findComponent } from '../../src/changes/resolve.js';
import { planState, type Action } from '../../src/changes/state.js';
import { useResources } from '../support/cleanup.js';
import { clientFor, failureOf } from '../support/client.js';
import type { FakeNiFi } from '../support/fake-nifi.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();

async function sample() {
	const nifi = await resources.nifi();
	return { nifi, ids: addSampleFlow(nifi) };
}
const plan = async (nifi: FakeNiFi, reference: string, action: Action) => {
	const client = clientFor(nifi);
	return planState(client, await findComponent(client, reference), action);
};
const refusal = async (nifi: FakeNiFi, reference: string, action: Action): Promise<string> => (await failureOf(plan(nifi, reference, action))).message;

describe('a processor', () => {
	it('is described while planning, and only changed when the plan runs', async () => {
		const { nifi, ids } = await sample();
		const change = await plan(nifi, 'Slow enrich', 'stop');
		expect(change.summary).toBe('Stop processor “Slow enrich” in NiFi Flow / Deliver');
		expect(nifi.changes).toEqual([]);
		expect(await change.run()).toBe('Processor “Slow enrich” in NiFi Flow / Deliver is now stopped');
		expect(nifi.flow.processors.get(ids.slowId)?.state).toBe('STOPPED');
		expect(nifi.changes).toEqual([`PUT /processors/${ids.slowId}/run-status`]);
	});

	it('can be started, disabled and enabled again', async () => {
		const { nifi } = await sample();
		const { id } = nifi.flow.addProcessor({ name: 'Extra' });
		const stateAfter = async (action: Action) => {
			await (await plan(nifi, 'Extra', action)).run();
			return nifi.flow.processors.get(id)?.state;
		};
		expect(await stateAfter('start')).toBe('RUNNING');
		expect(await stateAfter('stop')).toBe('STOPPED');
		expect(await stateAfter('disable')).toBe('DISABLED');
		expect(await stateAfter('enable')).toBe('STOPPED');
	});

	it('that runs is stopped first when it should be disabled', async () => {
		const { nifi, ids } = await sample();
		const change = await plan(nifi, 'Slow enrich', 'disable');
		expect(change.summary).toContain('Stop and disable');
		await change.run();
		expect(nifi.flow.processors.get(ids.slowId)).toMatchObject({ state: 'DISABLED', revision: 2 });
	});

	it('that is still finishing a task counts as stopped only when that is done', async () => {
		const { nifi, ids } = await sample();
		nifi.flow.updateProcessor(ids.slowId, { readsUntilIdle: 1 });
		const reads = () => nifi.count('GET', new RegExp(`/processors/${ids.slowId}$`));
		const change = await plan(nifi, 'Slow enrich', 'stop');
		const before = reads();
		expect(await change.run()).toContain('is now stopped');
		// The revision, the state with a busy thread, and the state without.
		expect(reads() - before).toBe(3);
	});

	it.each<[Action, string, string]>([
		['start', 'Slow enrich', 'is already running'], ['stop', 'Call billing API', 'is not running (invalid)'], ['enable', 'Slow enrich', 'is not disabled (running)'],
		['start', 'Off', 'is disabled. Enable it first.'], ['disable', 'Off', 'is already disabled'],
		['start', 'Call billing API', "cannot start until this is fixed:\n- 'HTTP URL' is invalid because HTTP URL is required\n- "],
	])('is not asked to %s when that makes no sense: “%s” %s', async (action, name, reason) => {
		const { nifi } = await sample();
		nifi.flow.addProcessor({ name: 'Off', state: 'DISABLED' });
		expect(await refusal(nifi, name, action)).toContain(reason);
	});
});

describe('a component that somebody else changed between plan and approval', () => {
	it('is changed all the same, because the latest revision is read right before', async () => {
		const { nifi, ids } = await sample();
		const change = await plan(nifi, 'Slow enrich', 'stop');
		nifi.flow.updateProcessor(ids.slowId, { name: 'Renamed meanwhile' });
		nifi.flow.updateProcessor(ids.slowId, { y: 999 });
		await change.run();
		expect(nifi.flow.processors.get(ids.slowId)).toMatchObject({ state: 'STOPPED', name: 'Renamed meanwhile', revision: 3 });
	});

	it('leads to the error of NiFi when the change is no longer possible', async () => {
		const { nifi } = await sample();
		const { id } = nifi.flow.addProcessor({ name: 'Extra' });
		const change = await plan(nifi, 'Extra', 'start');
		nifi.flow.updateProcessor(id, { validationErrors: ['broken meanwhile'] });
		expect(await failureOf(change.run())).toMatchObject({ kind: 'conflict', message: expect.stringContaining('not valid') });
	});
});

describe('a port', () => {
	it('is started and stopped like a processor', async () => {
		const { nifi, ids } = await sample();
		expect(await (await plan(nifi, 'Deliver / in', 'stop')).run()).toBe('Input port “in” in NiFi Flow / Deliver is now stopped');
		expect(await (await plan(nifi, 'Ingest / orders', 'stop')).run()).toContain('Output port “orders”');
		expect([ids.ordersInId, ids.ordersOutId].map(id => nifi.flow.ports.get(id)?.state)).toEqual(['STOPPED', 'STOPPED']);
	});
});

describe('a process group', () => {
	it('is stopped with everything in it, and the numbers are told before and after', async () => {
		const { nifi } = await sample();
		const change = await plan(nifi, 'Deliver', 'stop');
		expect(change).toMatchObject({ summary: 'Stop everything in process group “Deliver” in NiFi Flow: 3 components', warnings: [] });
		expect(await change.run()).toBe('Process group “Deliver” in NiFi Flow now has 0 running, 3 stopped, 0 invalid, 0 disabled');
	});

	it('that is the whole flow comes with a warning', async () => {
		const { nifi } = await sample();
		expect(await plan(nifi, 'root', 'stop')).toMatchObject({ summary: expect.stringContaining('“NiFi Flow”: 8 components'), warnings: ['This is the whole NiFi flow.'] });
	});

	it('tells what will be left out', async () => {
		const { nifi, ids } = await sample();
		expect((await plan(nifi, 'Billing', 'disable')).warnings).toEqual(['2 running components are skipped. Stop them first to disable them too.']);
		nifi.flow.updateProcessor(ids.tickId, { state: 'STOPPED' });
		expect((await plan(nifi, 'Billing', 'start')).warnings).toEqual(['1 invalid components are skipped.']);
	});

	it('is enabled again', async () => {
		const { nifi, ids } = await sample();
		nifi.flow.updateProcessor(ids.tickId, { state: 'DISABLED' });
		await (await plan(nifi, 'Billing', 'enable')).run();
		expect(nifi.flow.processors.get(ids.tickId)?.state).toBe('STOPPED');
	});

	it('is left alone when there is nothing to do', async () => {
		const { nifi } = await sample();
		expect(await refusal(nifi, 'Deliver', 'start')).toBe('There is nothing to start in process group “Deliver” in NiFi Flow (3 running, 0 stopped, 0 invalid, 0 disabled).');
	});
});

describe('a controller service', () => {
	it('is enabled and disabled', async () => {
		const { nifi } = await sample();
		const { id } = nifi.flow.addService({ name: 'Cache' });
		expect(await (await plan(nifi, 'Cache', 'enable')).run()).toBe('Controller service “Cache” in NiFi Flow is now enabled');
		expect(await (await plan(nifi, 'Cache', 'disable')).run()).toContain('is now disabled');
		expect(nifi.flow.services.get(id)).toMatchObject({ state: 'DISABLED', revision: 2 });
	});

	it('is not disabled while running components use it, and these are named', async () => {
		const { nifi } = await sample();
		expect(await refusal(nifi, 'Orders database', 'disable')).toContain('is in use. Stop or disable these first: “Tag order”.');
	});

	it('cannot be started, be enabled twice, or be enabled with problems', async () => {
		const { nifi } = await sample();
		nifi.flow.addService({ name: 'Broken', validationErrors: ['URL is required'] });
		expect(await refusal(nifi, 'Orders database', 'start')).toContain('cannot be started. Use enable or disable.');
		expect(await refusal(nifi, 'Orders database', 'enable')).toContain('is already enabled');
		expect(await refusal(nifi, 'Broken', 'enable')).toContain('cannot be enabled until this is fixed:\n- URL is required');
	});
});

describe('a funnel', () => {
	it('has no state', () => {
		expect(() => planState(clientFor({ url: 'http://unused' } as FakeNiFi), { kind: 'FUNNEL', id: 'f', name: 'funnel', groupId: 'g', groupPath: '' }, 'stop')).toThrow('A funnel has no state');
	});
});
