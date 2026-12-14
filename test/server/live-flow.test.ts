import { describe, expect, it } from 'vitest';
import type { GroupFlow, LiveStatus, SearchHit, StatusPoint } from '../../src/shared/api.js';
import { startApp } from '../support/app.js';
import { useResources } from '../support/cleanup.js';
import { LOGIN } from '../support/client.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();

async function signedIn() {
	const nifi = await resources.nifi({ nodes: ['node-1', 'node-2', 'node-3'], connectedNodes: 2, login: LOGIN });
	const ids = addSampleFlow(nifi);
	const browser = (await startApp(resources)).browser();
	await browser.signIn(nifi);
	return { nifi, ids, browser };
}

describe('the live flow', () => {
	it('shows the state of NiFi and its cluster', async () => {
		const { browser } = await signedIn();
		const { status, body, headers } = await browser.get('/status');
		expect({ status, body }).toMatchObject({ status: 200, body: { flow: { running: 8, invalid: 1 }, cluster: { clustered: true, connectedNodes: 2, totalNodes: 3 } } });
		expect((body as LiveStatus).at).toBeLessThanOrEqual(Date.now());
		expect(headers.get('cache-control')).toBe('no-store');
	});

	it('shows one group at a time, with the way back to the top', async () => {
		const { ids, browser } = await signedIn();
		const root = (await browser.get('/groups/root')).body as GroupFlow;
		expect(root.groups.map(group => group.name).sort()).toEqual(['Billing', 'Deliver', 'Ingest']);
		const deliver = (await browser.get(`/groups/${ids.deliverId}`)).body as GroupFlow;
		expect(deliver.path.map(crumb => crumb.name)).toEqual(['NiFi Flow', 'Deliver']);
		expect(deliver.processors.map(processor => processor.name)).toEqual(['Slow enrich', 'Audit log']);
	});

	it('shows the history of a processor and finds components', async () => {
		const { ids, browser } = await signedIn();
		expect((await browser.get(`/processors/${ids.slowId}/history`)).body as StatusPoint[]).toHaveLength(10);
		const hits = (await browser.get('/search?q=enrich')).body as SearchHit[];
		expect(hits.map(hit => hit.id)).toContain(ids.slowId);
		expect((await browser.get('/search?q=')).status).toBe(400);
	});

	it('passes on what NiFi has against a request', async () => {
		const { nifi, browser } = await signedIn();
		expect(await browser.get('/groups/no-such-group')).toMatchObject({ status: 404, body: { kind: 'not-found' } });
		nifi.fail({ path: /search-results/, status: 403, body: 'No.' });
		expect(await browser.get('/search?q=a')).toMatchObject({ status: 403, body: { kind: 'forbidden' } });
	});

	it('says soon that NiFi is in trouble, because the page asks again by itself', async () => {
		const { nifi, browser } = await signedIn();
		nifi.fail({ path: /process-groups\/root|flow\/status/, status: 503, body: 'Cluster is still voting' });
		expect((await browser.get('/groups/root')).status).toBe(502);
		expect((await browser.get('/status')).status).toBe(502);
		expect(nifi.count('GET', /process-groups\/root/)).toBe(1);
		expect(nifi.count('GET', /flow\/status/)).toBe(1);
	});

	it('does not let an id break out of its place in the address', async () => {
		const { nifi, browser } = await signedIn();
		const before = nifi.requests.length;
		expect((await browser.get(`/groups/${encodeURIComponent('root/../../access/token?x=')}`)).status).toBe(404);
		expect(nifi.requests.slice(before).map(request => request.path)).toEqual([expect.stringMatching(/^\/flow\/process-groups\/[^/]+$/)]);
	});

	it('tells the page to sign in again when the password no longer works', async () => {
		const { nifi, browser } = await signedIn();
		nifi.changePassword('another-password');
		nifi.expireTokens();
		expect(await browser.get('/groups/root')).toMatchObject({ status: 401, body: { kind: 'credentials' } });
	});

	it('stops asking NiFi when the browser has gone away', async () => {
		const { nifi, browser } = await signedIn();
		nifi.fail({ path: /process-groups\/root/, delayMs: 60_000 });
		const leave = new AbortController();
		const request = browser.fetch('/api/groups/root', { signal: leave.signal }).catch(() => 'left');
		await expect.poll(() => nifi.count('GET', /process-groups\/root/), { interval: 5 }).toBe(1);
		leave.abort();
		expect(await request).toBe('left');
		// The retry of an aborted request would show up here.
		nifi.recover();
		expect((await browser.get('/groups/root')).status).toBe(200);
		expect(nifi.count('GET', /process-groups\/root/)).toBe(2);
	});
});
