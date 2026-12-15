import { describe, expect, it } from 'vitest';
import { sleep } from '../../src/nifi/client.js';
import { getInfo } from '../../src/nifi/reads.js';
import { useResources } from '../support/cleanup.js';
import { clientFor, failureOf, LOGIN } from '../support/client.js';

const resources = useResources();
const NEW_GROUP = { revision: { version: 0 }, component: { name: 'New' } };

describe('a read that fails for a moment', () => {
	it.each([503, 429, 500, 502, 504])('is repeated after status %i until it works', async status => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /about/, times: 3, status });
		expect(await getInfo(clientFor(nifi))).toMatchObject({ version: '1.28.0' });
		expect(nifi.count('GET', /about/)).toBe(4);
	});

	it('is repeated after the connection was cut', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /about/, times: 2, reset: true });
		expect(await getInfo(clientFor(nifi))).toMatchObject({ version: '1.28.0' });
	});

	it('is repeated after NiFi did not answer in time', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /about/, times: 1, delayMs: 2000 });
		expect(await getInfo(clientFor(nifi, { timeoutMs: 100 }))).toMatchObject({ version: '1.28.0' });
	});

	it('is given up after the last retry, with the last reason', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /about/, status: 503, body: 'Cluster is still voting' });
		expect(await failureOf(getInfo(clientFor(nifi)))).toMatchObject({ kind: 'server', status: 503, message: 'Cluster is still voting' });
		expect(nifi.count('GET', /about/)).toBe(4);
	});

	it.each([400, 403, 404, 409])('is not repeated after status %i, which would not change', async status => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /about/, status });
		expect(await failureOf(getInfo(clientFor(nifi)))).toMatchObject({ status });
		expect(nifi.count('GET', /about/)).toBe(1);
	});

	it.each([429, 503])('waits as long as status %i asks before trying again', async status => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /about/, times: 1, status, headers: { 'Retry-After': '1' } });
		const started = Date.now();
		expect(await getInfo(clientFor(nifi, { retryDelaysMs: [0] }))).toMatchObject({ version: '1.28.0' });
		expect(Date.now() - started).toBeGreaterThanOrEqual(900);
	});
});

describe('a change that fails', () => {
	it.each([{ status: 503 }, { reset: true }])('is never repeated, because it may have happened: %o', async fault => {
		const nifi = await resources.nifi();
		const path = `/process-groups/${nifi.flow.rootId}/process-groups`;
		nifi.fail({ method: 'POST', path: /process-groups$/, ...fault });
		await failureOf(clientFor(nifi).post(path, NEW_GROUP));
		expect(nifi.count('POST', /process-groups$/)).toBe(1);
	});
});

describe('a request', () => {
	it('stops at once when it is cancelled, also between two attempts', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /about/, status: 503 });
		const abort = new AbortController();
		const answer = getInfo(clientFor(nifi, { retryDelaysMs: [60_000] }), { signal: abort.signal });
		const failure = failureOf(answer);
		await expect.poll(() => nifi.count('GET', /about/)).toBe(1);
		abort.abort();
		expect(await failure).toMatchObject({ kind: 'cancelled' });
		expect(nifi.count('GET', /about/)).toBe(1);
	});

	it('stops while NiFi is still thinking', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /about/, delayMs: 5000 });
		const abort = new AbortController();
		const failure = failureOf(getInfo(clientFor(nifi), { signal: abort.signal }));
		await expect.poll(() => nifi.count('GET', /about/)).toBe(1);
		abort.abort();
		expect(await failure).toMatchObject({ kind: 'cancelled' });
	});

	it('waits for its turn when many are sent at once', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /about/, delayMs: 20 });
		const client = clientFor(nifi, { maxConcurrentRequests: 2 });
		expect(await Promise.all(Array.from({ length: 6 }, () => getInfo(client)))).toHaveLength(6);
		expect(nifi.mostAtOnce).toBe(2);
	});

	it('keeps the path of a proxy in front of the API', async () => {
		const nifi = await resources.nifi();
		const client = clientFor(nifi, { url: `${nifi.url}/team-a/nifi/` });
		expect(client.url).toBe(`${nifi.url}/team-a`);
		expect(await getInfo(client)).toMatchObject({ version: '1.28.0' });
	});
});

describe('cookies', () => {
	it('that bind us to one node are sent back, NiFi’s own security cookies are not', async () => {
		const nifi = await resources.nifi({ login: LOGIN });
		const client = clientFor(nifi, LOGIN);
		// Sending `__Secure-Request-Token` back would make NiFi refuse every change.
		const created = await client.post<{ id: string }>(`/process-groups/${nifi.flow.rootId}/process-groups`, NEW_GROUP);
		expect(nifi.flow.groups.get(created.id)?.name).toBe('New');
		expect(nifi.requests.at(-1)?.headers.cookie).toBe('AFFINITY=node-1');
	});
});

describe('sleep', () => {
	it('ends early when it is cancelled, and at once when that already happened', async () => {
		const abort = new AbortController();
		const failure = failureOf(sleep(60_000, abort.signal));
		abort.abort();
		expect(await failure).toMatchObject({ kind: 'cancelled' });
		expect(await failureOf(sleep(60_000, abort.signal))).toMatchObject({ kind: 'cancelled' });
	});

	it('otherwise simply waits', async () => {
		await expect(sleep(1)).resolves.toBeUndefined();
	});
});
