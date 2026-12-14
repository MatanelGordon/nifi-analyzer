import { describe, expect, it } from 'vitest';
import { getInfo } from '../../src/nifi/reads.js';
import { useResources } from '../support/cleanup.js';
import { clientFor, failureOf, LOGIN } from '../support/client.js';
import { REJECTED_HOST_PAGE } from '../support/fake-nifi.js';

const resources = useResources();
const secured = () => resources.nifi({ login: LOGIN });

describe('signing in', () => {
	it('asks for one token and uses it for everything that follows', async () => {
		const nifi = await secured();
		const client = clientFor(nifi, LOGIN);
		await Promise.all([getInfo(client), getInfo(client), getInfo(client)]);
		await getInfo(client);
		expect(nifi.logins).toBe(1);
	});

	it('reports a wrong password before anything else happens', async () => {
		const nifi = await secured();
		const error = await failureOf(clientFor(nifi, { ...LOGIN, password: 'wrong' }).login());
		expect(error).toMatchObject({ kind: 'credentials', message: 'NiFi did not accept this username and password.' });
		expect(nifi.requests.map(r => r.path)).toEqual(['/access/token']);
	});

	it('can be tried again after it failed', async () => {
		const nifi = await secured();
		const client = clientFor(nifi, LOGIN);
		nifi.fail({ path: /access\/token/, times: 1, status: 503 });
		await expect(client.login()).rejects.toThrow();
		await expect(client.login()).resolves.toBeUndefined();
	});

	it('needs no username on an unsecured NiFi', async () => {
		const nifi = await resources.nifi();
		const client = clientFor(nifi);
		await client.login();
		expect(await getInfo(client)).toEqual({ version: '1.28.0', majorVersion: 1, timezone: 'UTC' });
		expect(nifi.count('POST', /access/)).toBe(0);
	});

	it('works on an unsecured NiFi even when a username was typed in', async () => {
		const nifi = await resources.nifi();
		expect(await getInfo(clientFor(nifi, LOGIN))).toMatchObject({ version: '1.28.0' });
	});

	it('says so when NiFi wants a login and none was given', async () => {
		const nifi = await secured();
		expect(await failureOf(getInfo(clientFor(nifi)))).toMatchObject({ kind: 'credentials', status: 401 });
	});
});

describe('a token that stops working', () => {
	it('is replaced when NiFi no longer accepts it, also for requests sent at the same time', async () => {
		const nifi = await secured();
		const client = clientFor(nifi, LOGIN);
		await client.login();
		nifi.expireTokens();
		const answers = await Promise.all(Array.from({ length: 5 }, () => getInfo(client)));
		expect(answers).toHaveLength(5);
		expect(nifi.logins).toBe(2);
	});

	it('is renewed before it expires', async () => {
		const nifi = await resources.nifi({ login: { ...LOGIN, tokenLifetimeMs: 30_000 } });
		const client = clientFor(nifi, LOGIN);
		await getInfo(client);
		await getInfo(client);
		expect(nifi.logins).toBe(2);
		expect(nifi.count('GET', /about/)).toBe(2);
	});

	it('leads to an error, not to an endless loop, when the new one is refused as well', async () => {
		const nifi = await secured();
		const client = clientFor(nifi, LOGIN);
		nifi.fail({ path: /about/, status: 401, body: 'Unauthorized' });
		expect(await failureOf(getInfo(client))).toMatchObject({ kind: 'credentials' });
		expect(nifi.count('GET', /about/)).toBe(2);
	});

	it('is replaced for a change too, because NiFi did nothing with the first try', async () => {
		const nifi = await secured();
		const client = clientFor(nifi, LOGIN);
		await client.login();
		nifi.expireTokens();
		const created = await client.post<{ id: string }>(`/process-groups/${nifi.flow.rootId}/process-groups`, { revision: { version: 0 }, component: { name: 'New' } });
		expect(nifi.flow.groups.get(created.id)?.name).toBe('New');
		expect(nifi.flow.groups.size).toBe(2);
	});
});

describe('an address that is not the NiFi API', () => {
	it('explains the HTML page NiFi 1 sends with status 200 for a host name it does not know', async () => {
		const nifi = await secured();
		nifi.fail({ path: /./, status: 200, body: REJECTED_HOST_PAGE, contentType: 'text/html' });
		expect(await failureOf(clientFor(nifi, LOGIN).login())).toMatchObject({ kind: 'rejected-host', message: expect.stringContaining('nifi.web.proxy.host') });
	});

	it('explains the same from NiFi 2, which answers with status 400', async () => {
		const nifi = await secured();
		nifi.fail({ path: /./, status: 400, body: '<html><head><title>Error 400 Invalid SNI</title></head></html>', contentType: 'text/html' });
		expect(await failureOf(clientFor(nifi, LOGIN).login())).toMatchObject({ kind: 'rejected-host' });
	});

	it('recognises the login page of a proxy', async () => {
		const nifi = await secured();
		nifi.fail({ path: /./, status: 200, body: '<!doctype html><title>Company login</title>', contentType: 'text/html' });
		expect(await failureOf(clientFor(nifi, LOGIN).login())).toMatchObject({ kind: 'not-nifi' });
		expect(await failureOf(getInfo(clientFor(nifi)))).toMatchObject({ kind: 'not-nifi' });
	});

	it('recognises another program that answers a login with something else', async () => {
		const nifi = await secured();
		nifi.fail({ path: /access/, status: 200, body: 'hello' });
		expect(await failureOf(clientFor(nifi, LOGIN).login())).toMatchObject({ kind: 'not-nifi' });
	});

	it('says that nothing listens there', async () => {
		const nifi = await secured();
		await nifi.stop();
		expect(await failureOf(clientFor(nifi, { ...LOGIN, retryDelaysMs: [] }).login())).toMatchObject({ kind: 'unreachable', message: expect.stringContaining('refused the connection') });
	});

	it('suggests http when the server does not speak HTTPS', async () => {
		const nifi = await secured();
		const client = clientFor(nifi, { ...LOGIN, url: nifi.url.replace('http:', 'https:'), retryDelaysMs: [] });
		expect(await failureOf(client.login())).toMatchObject({ kind: 'unreachable', message: expect.stringContaining('http://') });
	});
});
