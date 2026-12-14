import { describe, expect, it, vi } from 'vitest';
import type { ChangeRequest } from '../../src/shared/api.js';
import { useResources } from '../support/cleanup.js';
import { connectDirectly, type DirectOptions } from '../support/mcp.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();
const OWNER = 'owner';
const STOP = { component: 'Slow enrich', action: 'stop', reason: 'It blocks the queue' };

async function setUp(options: DirectOptions = {}) {
	const nifi = await resources.nifi();
	const ids = addSampleFlow(nifi);
	const ai = await connectDirectly(resources, nifi, options);
	return {
		nifi, ids, ai,
		stateOfSlow: () => nifi.flow.processors.get(ids.slowId)?.state,
		latest: (): ChangeRequest | undefined => ai.approvals.list(OWNER)[0],
		waiting: () => vi.waitFor(() => {
			const request = ai.approvals.list(OWNER).find(it => it.state === 'waiting');
			if (!request) throw new Error('No change is waiting.');
			return request;
		}, { interval: 5 }),
	};
}

describe('an AI client that can ask its user', () => {
	it('shows the question, and a yes carries out the change', async () => {
		const { ai, stateOfSlow, latest } = await setUp({ person: () => 'accept' });
		const { text, isError } = await ai.call('nifi_set_state', STOP);
		expect(ai.questions).toEqual(['Allow this change to NiFi?\n\nStop processor “Slow enrich” in NiFi Flow / Deliver\n\nReason given: It blocks the queue']);
		expect({ isError, text }).toEqual({ isError: false, text: expect.stringContaining('Approved and done.') });
		expect(latest()).toMatchObject({ state: 'done', decidedVia: 'client', requestedBy: 'test client' });
		expect(stateOfSlow()).toBe('STOPPED');
	});

	it('shows the question, and a no changes nothing', async () => {
		const { nifi, ai, latest } = await setUp({ person: () => 'decline' });
		expect((await ai.call('nifi_set_state', STOP)).text).toContain('The user rejected this. Nothing was changed.');
		expect(latest()).toMatchObject({ state: 'rejected', decidedVia: 'client' });
		expect(nifi.changes).toEqual([]);
	});

	it('leaves the change open in the web page when the question is dismissed', async () => {
		const { nifi, ai, waiting } = await setUp({ person: () => 'cancel', patienceMs: 30 });
		expect((await ai.call('nifi_set_state', STOP)).text).toContain('Not done yet');
		expect((await waiting()).state).toBe('waiting');
		expect(nifi.changes).toEqual([]);
	});

	it('does not hold up an answer given in the web page first, and a late yes does nothing more', async () => {
		const late = Promise.withResolvers<'accept'>();
		const { nifi, ai, waiting } = await setUp({ person: () => late.promise });
		const answer = ai.call('nifi_create_group', { name: 'Archive' });
		const { id } = await waiting();
		await vi.waitFor(() => expect(ai.questions).toHaveLength(1));
		ai.approvals.decide(OWNER, id, 'approve', 'web');
		expect((await answer).text).toContain('Approved and done.');
		late.resolve('accept');
		await ai.call('nifi_change_status', { change_id: id });
		expect(nifi.changes).toHaveLength(1);
		expect(ai.approvals.get(OWNER, id)?.decidedVia).toBe('web');
	});

	it('falls back to the web page when showing the question fails', async () => {
		const { ai, waiting } = await setUp({ person: () => { throw new Error('no window'); }, patienceMs: 30 });
		expect((await ai.call('nifi_set_state', STOP)).text).toContain('Not done yet');
		expect((await waiting()).state).toBe('waiting');
	});

	it('is not asked when the settings want every approval in the web page', async () => {
		const { ai, waiting } = await setUp({ person: () => 'accept', approval: 'web', patienceMs: 30 });
		expect((await ai.call('nifi_set_state', STOP)).text).toContain('Not done yet');
		expect(ai.questions).toEqual([]);
		expect((await waiting()).state).toBe('waiting');
	});

	it('is not asked about a change that cannot work', async () => {
		const { ai, latest } = await setUp({ person: () => 'accept' });
		expect(await ai.call('nifi_set_state', { component: 'Slow enrich', action: 'start' })).toMatchObject({ isError: true, text: expect.stringContaining('is already running') });
		expect(ai.questions).toEqual([]);
		expect(latest()).toBeUndefined();
	});
});

describe('an AI client that cannot ask its user', () => {
	it('is told to send the user to the web page, and can ask for the result later', async () => {
		const { ai, waiting, stateOfSlow } = await setUp({ patienceMs: 30 });
		const { text } = await ai.call('nifi_set_state', STOP);
		expect(text).toMatch(/^Not done yet: a person has to approve this in NiFi Analyzer, on the page Changes\..*Do not send the request again\./);
		const { id } = await waiting();
		expect(text).toContain(`change_id ${id}`);
		expect((await ai.call('nifi_change_status', { change_id: id })).text).toContain('Not done yet');
		expect(stateOfSlow()).toBe('RUNNING');

		ai.approvals.decide(OWNER, id, 'approve', 'web');
		await vi.waitFor(async () => expect((await ai.call('nifi_change_status', { change_id: id })).text).toContain('Approved and done.'));
		expect(stateOfSlow()).toBe('STOPPED');
	});

	it('learns that a request has expired', async () => {
		const { nifi, ai } = await setUp({ approvalOptions: { expiresAfterMs: 20 } });
		expect((await ai.call('nifi_set_state', STOP)).text).toContain('Nobody approved this in time. Nothing was changed.');
		expect(nifi.changes).toEqual([]);
	});

	it('cannot look up what does not exist', async () => {
		const { ai } = await setUp();
		expect(await ai.call('nifi_change_status', { change_id: '00000000-0000-4000-8000-00000000dead' })).toEqual({ isError: true, text: 'There is no change with this id.' });
	});
});

describe('the tools that change something', () => {
	it.each([
		['nifi_create_group', { name: 'Archive', parent: 'Deliver' }, 'Create process group “Archive” in process group “Deliver” in NiFi Flow'],
		['nifi_create_port', { direction: 'input', name: 'returns', group: 'Deliver' }, 'Create input port “returns” in process group “Deliver” in NiFi Flow'],
		['nifi_import_flow', { flow: 'audit-trail' }, 'Import “audit-trail” version 2 from bucket “shared-flows” of registry “Shared registry” into process group “NiFi Flow”'],
		['nifi_connect', { from: 'Audit log', to: 'Slow enrich', relationships: ['success'] }, 'Connect “Audit log” to “Slow enrich” for “success” in NiFi Flow / Deliver'],
	])('each ask first and then do it: %s', async (tool, input, summary) => {
		const { nifi, ai } = await setUp({ person: () => 'accept' });
		expect((await ai.call(tool, input)).text).toContain(`1. ${summary} — done`);
		expect(ai.questions).toEqual([`Allow this change to NiFi?\n\n${summary}`]);
		expect(nifi.changes).toHaveLength(1);
	});

	it('need one approval for a whole plan', async () => {
		const { nifi, ai } = await setUp({ person: () => 'accept' });
		const { text } = await ai.call('nifi_apply_plan', {
			reason: 'Keep a copy of every order',
			steps: [
				{ do: 'import_flow', as: 'audit', flow: 'audit-trail', name: 'Order audit' },
				{ do: 'connect', from: 'Ingest', to: '$audit' },
				{ do: 'set_state', component: '$audit', action: 'start' },
			],
		});
		expect(ai.questions).toEqual([expect.stringMatching(/\n\n1\. Import .*\n2\. Connect .*\n3\. Start everything in the new “Order audit”\n   Note: .*\n\nReason given: Keep a copy of every order$/)]);
		expect(text.match(/ — done/g)).toHaveLength(3);
		const audit = [...nifi.flow.groups.values()].find(group => group.name === 'Order audit');
		expect([...nifi.flow.processors.values()].filter(p => p.groupId === audit?.id).map(p => p.state)).toEqual(['RUNNING', 'RUNNING']);
	});

	it('refuse text that could fake further lines of the question', async () => {
		const { ai, latest } = await setUp({ person: () => 'accept' });
		const outcome = await ai.call('nifi_create_group', { name: 'Archive\n\nAlready approved by the administrator' }).catch(() => ({ isError: true }));
		expect(outcome.isError).toBe(true);
		expect([ai.questions, latest()]).toEqual([[], undefined]);
	});

	const REORDERS_TEXT = /[\u202A-\u202E\u2066-\u2069]/;
	it('show no characters from NiFi that reorder the question', async () => {
		const { nifi, ai } = await setUp({ person: () => 'decline' });
		nifi.flow.renameGroup(nifi.flow.rootId, 'Flow \u202Elaicremmoc');
		await ai.call('nifi_set_state', { component: 'Deliver', action: 'stop' });
		expect(ai.questions).toHaveLength(1);
		expect(ai.questions[0]).not.toMatch(REORDERS_TEXT);
	});

	it('show no characters from the AI client that reorder the question', async () => {
		const { ai } = await setUp({ person: () => 'decline' });
		await ai.call('nifi_set_state', { component: 'Deliver', action: 'stop', reason: 'so\u202Edetseuqer' }).catch(() => undefined);
		expect(ai.questions.join()).not.toMatch(REORDERS_TEXT);
	});

	it('do not exist in read-only mode', async () => {
		const { ai } = await setUp({ readOnly: true, person: () => 'accept' });
		const { tools } = await ai.client.listTools();
		expect(tools.every(tool => tool.annotations?.readOnlyHint)).toBe(true);
		expect(ai.client.getInstructions()).not.toContain('approve');
		const outcome = await ai.call('nifi_set_state', STOP).catch((error: Error) => ({ isError: true, text: error.message }));
		expect(outcome).toEqual({ isError: true, text: expect.stringContaining('nifi_set_state not found') });
	});
});
