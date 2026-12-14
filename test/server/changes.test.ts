import { describe, expect, it } from 'vitest';
import type { ChangeRequest } from '../../src/shared/api.js';
import { startApp, type Browser } from '../support/app.js';
import { useResources } from '../support/cleanup.js';
import { connectTo } from '../support/mcp.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();
const STOP = { component: 'Slow enrich', action: 'stop', reason: 'It blocks the queue' };

async function setUp() {
	const nifi = await resources.nifi();
	const ids = addSampleFlow(nifi);
	const app = await startApp(resources);
	const browser = app.browser();
	await browser.signIn(nifi);
	const { token } = (await browser.post('/mcp-token')).body as { token: string };
	const ai = await connectTo(resources, app.url, token);
	return { nifi, ids, app, browser, ai };
}
const changes = async (browser: Browser): Promise<readonly ChangeRequest[]> => (await browser.get('/changes')).body as readonly ChangeRequest[];
async function waiting(browser: Browser): Promise<ChangeRequest> {
	const { promise, resolve } = Promise.withResolvers<ChangeRequest>();
	await expect.poll(async () => {
		const [first] = (await changes(browser)).filter(change => change.state === 'waiting');
		if (first) resolve(first);
		return first;
	}, { interval: 10 }).toBeDefined();
	return promise;
}

describe('a change that an AI client asks for', () => {
	it('shows up in the page and runs once the user approves it there', async () => {
		const { nifi, ids, browser, ai } = await setUp();
		const answer = ai.call('nifi_set_state', STOP);
		const change = await waiting(browser);
		expect(change).toMatchObject({ reason: 'It blocks the queue', requestedBy: 'test client', steps: [{ summary: 'Stop processor “Slow enrich” in NiFi Flow / Deliver' }] });
		expect(nifi.changes).toEqual([]);

		expect(await browser.post(`/changes/${change.id}`, { decision: 'approve' })).toMatchObject({ status: 200, body: { state: 'running', decidedVia: 'web' } });
		expect((await answer).text).toMatch(/^Approved and done\.\nchange_id .*\n\n1\. Stop processor “Slow enrich” in NiFi Flow \/ Deliver — done\n {3}Processor “Slow enrich” .* is now stopped$/);
		expect(nifi.flow.processors.get(ids.slowId)?.state).toBe('STOPPED');
		expect(await changes(browser)).toMatchObject([{ id: change.id, state: 'done' }]);
	});

	it('does nothing once the user rejects it, and can be decided only once', async () => {
		const { nifi, browser, ai } = await setUp();
		const answer = ai.call('nifi_create_group', { name: 'Archive' });
		const { id } = await waiting(browser);
		expect((await browser.post(`/changes/${id}`, { decision: 'reject' })).body).toMatchObject({ state: 'rejected' });
		expect((await answer).text).toContain('The user rejected this. Nothing was changed.');
		expect(await browser.post(`/changes/${id}`, { decision: 'approve' })).toMatchObject({ status: 409, body: { error: 'This change was already decided or has expired.' } });
		expect(nifi.changes).toEqual([]);
	});

	it('cannot be seen or decided by another user', async () => {
		const { nifi, app, browser, ai } = await setUp();
		void ai.call('nifi_set_state', STOP).catch(() => undefined);
		const { id } = await waiting(browser);
		const stranger = app.browser();
		await stranger.signIn(nifi, { username: 'somebody-else' as 'admin' });
		expect(await changes(stranger)).toEqual([]);
		expect((await stranger.post(`/changes/${id}`, { decision: 'approve' })).status).toBe(409);
		expect(await changes(browser)).toMatchObject([{ id, state: 'waiting' }]);
		expect(nifi.changes).toEqual([]);
	});

	it('is only decided by a clear answer', async () => {
		const { browser, ai } = await setUp();
		void ai.call('nifi_set_state', STOP).catch(() => undefined);
		const { id } = await waiting(browser);
		for (const body of [{}, { decision: 'yes' }, { approve: true }]) expect((await browser.post(`/changes/${id}`, body)).status).toBe(400);
		expect((await browser.post('/changes/unknown', { decision: 'approve' })).status).toBe(409);
		expect((await changes(browser))[0]?.state).toBe('waiting');
	});
});

describe('the key for AI clients', () => {
	it('is shown once, and its use can be followed', async () => {
		const nifi = await resources.nifi();
		const app = await startApp(resources);
		const browser = app.browser();
		await browser.signIn(nifi);
		expect((await browser.get('/mcp-token')).body).toEqual({ active: false, createdAt: null, lastUsedAt: null, readOnly: false });

		const created = await browser.post('/mcp-token');
		expect(created).toMatchObject({ status: 201, body: { token: expect.stringMatching(/^nifi_[\w-]{43}$/) } });
		const { token } = created.body as { token: string };
		const unused = await browser.get('/mcp-token');
		expect(unused.body).toEqual({ active: true, createdAt: expect.any(Number), lastUsedAt: null, readOnly: false });
		expect(JSON.stringify(unused.body)).not.toContain(token);

		await connectTo(resources, app.url, token);
		expect((await browser.get('/mcp-token')).body).toMatchObject({ lastUsedAt: expect.any(Number) });
	});

	it('stops working at once when it is revoked or replaced', async () => {
		const { app, browser, ai } = await setUp();
		expect((await ai.call('nifi_overview')).isError).toBe(false);
		const { token: second } = (await browser.post('/mcp-token')).body as { token: string };
		await expect(ai.call('nifi_overview')).rejects.toThrow(/no longer valid|Unauthorized/);

		const next = await connectTo(resources, app.url, second);
		expect((await next.call('nifi_overview')).isError).toBe(false);
		expect((await browser.delete('/mcp-token')).status).toBe(204);
		await expect(next.call('nifi_overview')).rejects.toThrow(/no longer valid|Unauthorized/);
		expect((await browser.get('/mcp-token')).body).toMatchObject({ active: false });
	});

	it('goes on working after the user signs out of the page', async () => {
		const { browser, ai } = await setUp();
		await browser.delete('/session');
		expect((await ai.call('nifi_overview')).isError).toBe(false);
	});
});
