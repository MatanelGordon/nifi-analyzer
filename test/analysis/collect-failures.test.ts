import { describe, expect, it } from 'vitest';
import { useResources } from '../support/cleanup.js';
import { clientFor, failureOf, LOGIN } from '../support/client.js';
import { collectInto } from '../support/collecting.js';
import { rows } from '../support/database.js';
import type { FakeNiFi } from '../support/fake-nifi.js';
import { addSampleFlow, SAMPLE_NOW } from '../support/sample-flow.js';

const resources = useResources();

const issuesOf = (filePath: string) => rows<{ step: string; component: string; message: string }>(filePath, 'SELECT step, component_name AS component, message FROM collection_issues ORDER BY id');
const addProcessors = (nifi: FakeNiFi, count: number): string[] => Array.from({ length: count }, (_, i) => nifi.flow.addProcessor({ name: `P${i}` }).id);
/** Enough turns of the event loop for requests that should not be sent to show up. */
const settle = async (nifi: FakeNiFi): Promise<number> => {
	let before = -1;
	for (let quiet = 0; quiet < 5; quiet = nifi.requests.length === before ? quiet + 1 : 0) {
		before = nifi.requests.length;
		await new Promise(resolve => setTimeout(resolve, 10));
	}
	return nifi.requests.length;
};

describe('something that cannot be read does not end the analysis', () => {
	it('a processor whose history always fails becomes an issue, the others are complete', async () => {
		const nifi = await resources.nifi();
		const sample = addSampleFlow(nifi);
		nifi.fail({ path: new RegExp(`processors/${sample.slowId}/status/history`), status: 500, body: 'An unexpected error has occurred.' });
		const { filePath, summary, messages } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(summary).toMatchObject({ processors: 7, issues: 1 });
		expect(issuesOf(filePath)).toEqual([{ step: 'metrics', component: 'Slow enrich', message: 'An unexpected error has occurred.' }]);
		expect(messages).toContainEqual({ level: 'warning', text: 'Slow enrich: An unexpected error has occurred.' });
		expect(rows(filePath, 'SELECT COUNT(DISTINCT processor_id) AS measured FROM processors_status_history')).toEqual([{ measured: 5 }]);
	});

	it('a short outage leaves no trace, because reads are repeated', async () => {
		const nifi = await resources.nifi();
		addSampleFlow(nifi);
		nifi.fail({ path: /status\/history/, times: 2, status: 503 }, { path: /bulletin/, times: 2, status: 429 }, { path: /process-groups/, times: 2, reset: true });
		expect((await collectInto(resources.tempDir(), clientFor(nifi))).summary).toMatchObject({ processors: 7, issues: 0 });
	});

	it('a group that cannot be opened is named, and its siblings are read', async () => {
		const nifi = await resources.nifi();
		const sample = addSampleFlow(nifi);
		nifi.fail({ path: new RegExp(`flow/process-groups/${sample.deliverId}$`), status: 403, body: 'Unable to view this group.' });
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(summary).toMatchObject({ groups: 3, processors: 5, issues: 1 });
		expect(issuesOf(filePath)).toEqual([{ step: 'groups', component: 'Deliver', message: 'Unable to view this group.' }]);
		expect(rows(filePath, 'SELECT name FROM process_groups WHERE name = \'Deliver\'')).toHaveLength(1);
	});

	it('a processor the user may not read is kept with its id, and the gap is explained', async () => {
		const nifi = await resources.nifi();
		const sample = addSampleFlow(nifi);
		const hidden = nifi.flow.addProcessor({ groupId: sample.billingId, name: 'Secret', readable: false, state: 'RUNNING' });
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(summary.processors).toBe(8);
		expect(rows(filePath, `SELECT name, type, pg_id, run_status FROM processors_info WHERE id = '${hidden.id}'`))
			.toEqual([{ name: 'No permission to view', type: 'Processor', pg_id: sample.billingId, run_status: 'Running' }]);
		expect(issuesOf(filePath)[0]).toMatchObject({ component: 'Permissions', message: expect.stringContaining('1 processors are hidden') });
		expect(JSON.stringify(rows(filePath, 'SELECT * FROM processors_info'))).not.toContain('Secret');
	});

	it('messages that cannot be read are an issue', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /bulletin/, status: 403 });
		expect(issuesOf((await collectInto(resources.tempDir(), clientFor(nifi))).filePath)).toMatchObject([{ step: 'bulletins', component: 'Bulletins' }]);
	});

	it('missing cluster nodes are pointed out', async () => {
		const nifi = await resources.nifi({ nodes: ['node1', 'node2', 'node3'], connectedNodes: 2 });
		const { filePath, messages } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(messages[0]?.text).toBe('Connected to NiFi 1.28.0, cluster with 2 of 3 nodes connected');
		expect(issuesOf(filePath)).toMatchObject([{ component: 'Cluster', message: expect.stringContaining('Only 2 of 3 nodes') }]);
	});
});

describe('provenance that cannot be read', () => {
	it('for lack of permission is said once, and not tried for every processor', async () => {
		const nifi = await resources.nifi();
		addProcessors(nifi, 20);
		nifi.fail({ method: 'POST', path: /provenance/, status: 403, body: 'Access is denied.' });
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(summary).toMatchObject({ events: 0, issues: 1 });
		expect(issuesOf(filePath)).toMatchObject([{ component: 'Provenance', message: expect.stringContaining('may not read provenance') }]);
		expect(nifi.count('POST', /provenance/)).toBeLessThanOrEqual(2);
	});

	it('for one processor does not affect the others', async () => {
		const nifi = await resources.nifi();
		const [first = '', second = ''] = addProcessors(nifi, 2);
		nifi.provenance.add({ eventId: 1, time: SAMPLE_NOW, componentId: first }, { eventId: 2, time: SAMPLE_NOW, componentId: second });
		nifi.fail({ method: 'POST', path: /provenance/, times: 1, status: 409, body: 'Index is being rebuilt' });
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(summary).toMatchObject({ events: 1, issues: 1 });
		expect(issuesOf(filePath)).toMatchObject([{ step: 'provenance', message: 'Index is being rebuilt' }]);
	});

	it('during a short outage is simply asked for again', async () => {
		const nifi = await resources.nifi();
		const [id = ''] = addProcessors(nifi, 1);
		nifi.provenance.add({ eventId: 1, time: SAMPLE_NOW, componentId: id });
		nifi.fail({ method: 'POST', path: /provenance/, times: 2, status: 503, body: 'Cluster is still voting' });
		expect((await collectInto(resources.tempDir(), clientFor(nifi))).summary).toMatchObject({ events: 1, issues: 0 });
	});

	it.each([
		['NiFi going away', { reset: true }, 'NiFi stopped answering'],
		['a login that stops working', { status: 401, body: 'Unauthorized' }, 'could not be read'],
	])('because of %s does not cost everything that was read before', async (_, failure, reason) => {
		const nifi = await resources.nifi({ login: LOGIN });
		addProcessors(nifi, 30);
		nifi.fail({ path: /provenance/, ...failure });
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi, { ...LOGIN, retryDelaysMs: [] }));
		expect(summary).toMatchObject({ processors: 30, events: 0 });
		expect(issuesOf(filePath).at(-1)).toMatchObject({ component: 'Provenance', message: expect.stringContaining(reason) });
		expect(rows(filePath, 'SELECT COUNT(*) AS processors FROM processors_info')).toEqual([{ processors: 30 }]);
	});

	it('for lack of room on the disk ends with what fits, and says so', async () => {
		const nifi = await resources.nifi();
		const ids = addProcessors(nifi, 5);
		nifi.provenance.add(...ids.map((componentId, i) => ({ eventId: i + 1, time: SAMPLE_NOW, componentId })));
		let pages = 0;
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi), { hasRoom: () => ++pages <= 2 });
		expect(summary).toMatchObject({ events: 2, issues: 1 });
		expect(issuesOf(filePath)).toMatchObject([{ component: 'Provenance', message: 'Stopped after 2 events because the disk is nearly full.' }]);
	});

	it('on one node of a cluster is an issue next to the events of the others', async () => {
		const nifi = await resources.nifi({ nodes: ['node1', 'node2'] });
		const [id = ''] = addProcessors(nifi, 1);
		nifi.provenance.add({ eventId: 1, node: 0, time: SAMPLE_NOW, componentId: id });
		nifi.provenance.configure({ errors: ['node2:8080 -- Failed to perform query'] });
		const { filePath, summary } = await collectInto(resources.tempDir(), clientFor(nifi));
		expect(summary.events).toBe(1);
		expect(issuesOf(filePath)).toMatchObject([{ step: 'provenance', message: expect.stringContaining('node2:8080') }]);
	});

	it('completely, because there are more than 2,000 events, is never passed over in silence', async () => {
		const nifi = await resources.nifi();
		const [id = ''] = addProcessors(nifi, 1);
		nifi.provenance.add(...Array.from({ length: 5000 }, (_, i) => ({ eventId: i + 1, time: SAMPLE_NOW + i * 100, componentId: id })));
		const { summary } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 10_000 });
		expect(summary).toMatchObject({ events: 5000, issues: 0 });
	});
});

describe('what does end the analysis', () => {
	it('is a starting group that cannot be read', async () => {
		const nifi = await resources.nifi();
		expect(await failureOf(collectInto(resources.tempDir(), clientFor(nifi), { groupId: 'gone' }))).toMatchObject({ kind: 'not-found' });
	});

	it('is a login that stops working', async () => {
		const nifi = await resources.nifi({ login: LOGIN });
		addSampleFlow(nifi);
		const client = clientFor(nifi, LOGIN);
		await client.login();
		nifi.fail({ path: /status\/history/, status: 401, body: 'Unauthorized' });
		expect(await failureOf(collectInto(resources.tempDir(), client))).toMatchObject({ kind: 'credentials' });
	});

	it('is NiFi going away, long before every processor has timed out', async () => {
		const nifi = await resources.nifi();
		addProcessors(nifi, 60);
		nifi.fail({ path: /status\/history/, reset: true });
		expect(await failureOf(collectInto(resources.tempDir(), clientFor(nifi, { retryDelaysMs: [] })))).toMatchObject({ kind: 'unreachable', message: expect.stringContaining('NiFi stopped answering') });
	});

	it('is cancelling, at any moment', async () => {
		const nifi = await resources.nifi();
		addProcessors(nifi, 30);
		nifi.fail({ path: /status\/history/, delayMs: 5000 });
		const abort = new AbortController();
		const failure = failureOf(collectInto(resources.tempDir(), clientFor(nifi), { signal: abort.signal }));
		await expect.poll(() => nifi.count('GET', /status\/history/)).toBeGreaterThan(0);
		abort.abort();
		expect(await failure).toMatchObject({ kind: 'cancelled' });
		expect(nifi.count('GET', /status\/history/)).toBeLessThan(30);
	});
});

describe('after the analysis has ended with an error', () => {
	// With 300 processors this sends 50 more logins with a password that no longer works, which can lock the account.
	it('the wrong password is not tried again and again', async () => {
		const nifi = await resources.nifi({ login: LOGIN });
		addProcessors(nifi, 60);
		const client = clientFor(nifi, LOGIN);
		await client.login();
		nifi.changePassword('changed-meanwhile');
		nifi.fail({ path: /status\/history/, status: 401, body: 'Unauthorized' });
		expect(await failureOf(collectInto(resources.tempDir(), client))).toMatchObject({ kind: 'credentials' });
		await settle(nifi);
		// The first one worked, the second one found out about the new password.
		expect(nifi.count('POST', /access\/token/)).toBeLessThanOrEqual(3);
	});

	it('nothing more is sent when NiFi went away', async () => {
		const nifi = await resources.nifi();
		addProcessors(nifi, 60);
		nifi.fail({ path: /status\/history/, reset: true });
		await failureOf(collectInto(resources.tempDir(), clientFor(nifi, { retryDelaysMs: [] })));
		const sentWhenItFailed = nifi.requests.length;
		expect(await settle(nifi) - sentWhenItFailed).toBeLessThan(10);
	});
});
