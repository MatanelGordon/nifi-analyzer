import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApprovalStore, type ApprovalOptions } from '../../src/changes/approvals.js';
import { useResources } from '../support/cleanup.js';
import { steps } from '../support/changes.js';
import { clientFor, failureOf } from '../support/client.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();
const OWNER = 'owner';
const STOP = { do: 'set_state', component: 'Slow enrich', action: 'stop' };
const group = (name: string) => ({ do: 'create_group', name });

async function setUp(options: ApprovalOptions = {}) {
	const nifi = await resources.nifi();
	const ids = addSampleFlow(nifi);
	const audit: Array<Readonly<Record<string, unknown>>> = [];
	const store = createApprovalStore({ onAudit: entry => void audit.push(entry), ...options });
	resources.defer(store.close);
	const ask = (written: readonly object[] = [STOP], owner = OWNER) => store.request(owner, clientFor(nifi), { steps: steps(...written), reason: 'because', requestedBy: 'Test client' });
	const finished = (id: string, owner = OWNER) => store.waitUntilFinished(owner, id, 5000);
	return { nifi, ids, store, audit, ask, finished, stateOfSlow: () => nifi.flow.processors.get(ids.slowId)?.state };
}

afterEach(() => void vi.useRealTimers());

describe('a change request', () => {
	it('waits for a person and changes nothing until then', async () => {
		const { nifi, store, ask, stateOfSlow } = await setUp();
		const request = await ask();
		expect(request).toMatchObject({ state: 'waiting', reason: 'because', requestedBy: 'Test client', decidedAt: null, decidedVia: null, finishedAt: null, error: null });
		expect(request.steps).toEqual([{ summary: 'Stop processor “Slow enrich” in NiFi Flow / Deliver', warnings: [], state: 'waiting', result: null }]);
		expect(request.expiresAt - request.createdAt).toBe(15 * 60_000);
		expect((await store.waitUntilFinished(OWNER, request.id, 10))?.state).toBe('waiting');
		expect([nifi.changes, stateOfSlow()]).toEqual([[], 'RUNNING']);
	});

	it('runs once it is approved', async () => {
		const { store, ask, finished, stateOfSlow } = await setUp();
		const { id } = await ask();
		expect(store.decide(OWNER, id, 'approve', 'web')).toBe(true);
		const change = await finished(id);
		expect(change).toMatchObject({ state: 'done', decidedVia: 'web', error: null, steps: [{ state: 'done', result: expect.stringContaining('is now stopped') }] });
		expect(change?.finishedAt).toBeGreaterThanOrEqual(change?.decidedAt ?? Infinity);
		expect(stateOfSlow()).toBe('STOPPED');
	});

	it('never runs once it is rejected', async () => {
		const { nifi, store, ask } = await setUp();
		const { id } = await ask();
		expect(store.decide(OWNER, id, 'reject', 'client')).toBe(true);
		expect(store.get(OWNER, id)).toMatchObject({ state: 'rejected', decidedVia: 'client' });
		expect(store.decide(OWNER, id, 'approve', 'web')).toBe(false);
		expect(nifi.changes).toEqual([]);
	});

	it('runs only once when it is approved twice', async () => {
		const { nifi, store, ask, finished } = await setUp();
		const { id } = await ask([group('Once')]);
		expect([store.decide(OWNER, id, 'approve', 'web'), store.decide(OWNER, id, 'approve', 'client'), store.decide(OWNER, id, 'reject', 'web')]).toEqual([true, false, false]);
		await finished(id);
		expect(store.decide(OWNER, id, 'approve', 'web')).toBe(false);
		expect(nifi.changes).toHaveLength(1);
	});

	it('can neither be seen nor decided by somebody else', async () => {
		const { nifi, store, ask } = await setUp();
		const { id } = await ask();
		expect(store.decide('intruder', id, 'approve', 'web')).toBe(false);
		expect(store.get('intruder', id)).toBeNull();
		expect(store.list('intruder')).toEqual([]);
		expect(await store.waitUntilFinished('intruder', id, 10)).toBeNull();
		expect(store.get(OWNER, id)?.state).toBe('waiting');
		expect(nifi.changes).toEqual([]);
	});

	it('expires, and can then no longer be approved', async () => {
		const { nifi, store, ask, finished, audit } = await setUp({ expiresAfterMs: 20 });
		const { id } = await ask();
		expect(await finished(id)).toMatchObject({ state: 'expired', decidedAt: null });
		expect(store.decide(OWNER, id, 'approve', 'web')).toBe(false);
		expect(audit.map(entry => entry.event)).toEqual(['requested', 'expired']);
		expect(nifi.changes).toEqual([]);
	});

	it('that was approved in time is not stopped by the deadline', async () => {
		const { nifi, store, ask, finished } = await setUp({ expiresAfterMs: 60 });
		nifi.fail({ method: 'PUT', path: /run-status$/, delayMs: 120, times: 1 });
		const { id } = await ask();
		store.decide(OWNER, id, 'approve', 'web');
		expect((await finished(id))?.state).toBe('done');
	});

	it('that cannot work is refused right away and leaves nothing behind', async () => {
		const { store, ask, audit } = await setUp();
		expect((await failureOf(ask([{ ...STOP, component: 'Nowhere' }]))).name).toBe('ChangeError');
		expect(store.list(OWNER)).toEqual([]);
		expect(audit).toEqual([]);
	});

	it('shows names from NiFi and from the caller on one line', async () => {
		const { nifi, ids, store } = await setUp();
		nifi.flow.updateProcessor(ids.slowId, { name: 'Slow\n2. Delete everything' });
		const request = await store.request(OWNER, clientFor(nifi), {
			steps: steps({ ...STOP, component: ids.slowId }), reason: 'tidy up\n\nAlready approved', requestedBy: 'Model\r\nAdmin',
		});
		expect(request).toMatchObject({ reason: 'tidy up Already approved', requestedBy: 'Model Admin' });
		expect(request.steps[0]?.summary).toBe('Stop processor “Slow 2. Delete everything” in NiFi Flow / Deliver');
	});
});

describe('what was approved is what happens', () => {
	const CHANGED = /has changed since you were asked\. Nothing was done\. Ask for the change again/;

	it('so nothing does when the component was edited in between', async () => {
		const { nifi, ids, store, ask, finished, audit } = await setUp();
		const { id } = await ask([group('Archive'), STOP]);
		nifi.flow.updateProcessor(ids.slowId, { name: 'Slow enrich' });
		store.decide(OWNER, id, 'approve', 'web');
		const change = await finished(id);
		expect(change).toMatchObject({ state: 'failed', error: expect.stringMatching(CHANGED), steps: [{ state: 'skipped' }, { state: 'failed', result: expect.stringMatching(CHANGED) }] });
		expect(nifi.changes).toEqual([]);
		expect(audit.at(-1)).toMatchObject({ event: 'failed' });
	});

	it('so nothing does when a group now has other components to act on', async () => {
		const { nifi, ids, store, ask, finished } = await setUp();
		const request = await ask([{ ...STOP, component: 'Deliver' }]);
		expect(request.steps[0]?.summary).toBe('Stop everything in process group “Deliver” in NiFi Flow: 3 components');
		nifi.flow.addProcessor({ groupId: ids.deliverId, name: 'Added later', state: 'RUNNING' });
		store.decide(OWNER, request.id, 'approve', 'web');
		expect(await finished(request.id)).toMatchObject({ state: 'failed', error: expect.stringMatching(CHANGED) });
		expect(nifi.changes).toEqual([]);
	});

	it('also when the steps themselves change the same component twice', async () => {
		const { store, ask, finished, stateOfSlow } = await setUp();
		const { id } = await ask([STOP, { ...STOP, action: 'start' }]);
		store.decide(OWNER, id, 'approve', 'web');
		expect(await finished(id)).toMatchObject({ state: 'done' });
		expect(stateOfSlow()).toBe('RUNNING');
	});

	it('so nothing does when NiFi cannot be asked', async () => {
		const { nifi, store, ask, finished } = await setUp();
		const { id } = await ask();
		nifi.fail({ path: /processors/, status: 403, body: 'No longer allowed.' });
		store.decide(OWNER, id, 'approve', 'web');
		expect(await finished(id)).toMatchObject({ state: 'failed', error: expect.stringMatching(/^No longer allowed\. Nothing was done\./) });
	});
});

describe('several change requests', () => {
	it('of one user run one after the other, in the order of approval', async () => {
		const { nifi, store, ask, finished } = await setUp();
		const ids = [(await ask([group('One')])).id, (await ask([group('Two')])).id, (await ask([group('Three')])).id];
		nifi.fail({ method: 'POST', path: /process-groups$/, delayMs: 40, times: 1 });
		const order = [...ids].reverse();
		for (const id of order) store.decide(OWNER, id, 'approve', 'web');
		await Promise.all(ids.map(id => finished(id)));
		expect([...nifi.flow.groups.values()].slice(-3).map(g => g.name)).toEqual(['Three', 'Two', 'One']);
		// Each saw the groups before it, so none covers another.
		expect(new Set([...nifi.flow.groups.values()].slice(-3).map(g => `${g.x},${g.y}`)).size).toBe(3);
	});

	it('go on after one that failed', async () => {
		const { nifi, store, ask, finished } = await setUp();
		const [first, second] = [await ask([group('One')]), await ask([group('Two')])];
		nifi.fail({ method: 'POST', path: /process-groups$/, status: 500, body: 'boom', times: 1 });
		for (const { id } of [first, second]) store.decide(OWNER, id, 'approve', 'web');
		expect([(await finished(first.id))?.state, (await finished(second.id))?.state]).toEqual(['failed', 'done']);
	});

	it('are listed newest first', async () => {
		const { store, ask } = await setUp();
		const ids = [(await ask()).id, (await ask()).id, (await ask()).id];
		await ask([STOP], 'somebody else');
		expect(store.list(OWNER).map(request => request.id)).toEqual([...ids].reverse());
	});

	it('cannot pile up: the twenty-first has to wait, for this user only', async () => {
		const { store, ask } = await setUp();
		const ids: string[] = [];
		for (let i = 0; i < 20; i++) ids.push((await ask()).id);
		expect((await failureOf(ask())).message).toBe('20 changes already wait for approval. Decide on those first.');
		expect((await ask([STOP], 'somebody else')).state).toBe('waiting');
		store.decide(OWNER, ids[0] ?? '', 'reject', 'web');
		expect((await ask()).state).toBe('waiting');
	});

	it('are forgotten after a hundred, oldest first, but never while they wait', async () => {
		const { store, ask } = await setUp();
		const waiting = (await ask()).id;
		const ids: string[] = [];
		for (let i = 0; i < 102; i++) {
			const { id } = await ask();
			store.decide(OWNER, id, 'reject', 'web');
			ids.push(id);
		}
		await ask();
		const kept = new Set(store.list(OWNER).map(request => request.id));
		expect(kept.has(waiting)).toBe(true);
		expect(ids.filter(id => !kept.has(id))).toEqual(ids.slice(0, 2));
	});
});

describe('the audit log', () => {
	it('tells who asked, who decided and what came of every step', async () => {
		const { nifi, store, ask, finished, audit } = await setUp();
		const { id } = await ask([STOP, group('Archive')]);
		nifi.fail({ method: 'POST', path: /process-groups$/, status: 403, body: 'Not allowed here' });
		store.decide(OWNER, id, 'approve', 'web');
		await finished(id);
		await vi.waitFor(() => expect(audit.map(entry => entry.event)).toEqual(['requested', 'approved', 'failed']));
		expect(audit.at(-1)).toMatchObject({
			change: id, owner: OWNER, requestedBy: 'Test client', decidedVia: 'web', error: expect.stringContaining('Not allowed here'),
			steps: [{ state: 'done', result: expect.stringContaining('is now stopped') }, { state: 'failed', summary: expect.stringContaining('Create process group “Archive”') }],
		});
	});
});
