import { describe, expect, it, vi } from 'vitest';
import { startApp } from '../support/app.js';
import { useResources } from '../support/cleanup.js';
import { LOGIN } from '../support/client.js';

const resources = useResources();

const secured = () => resources.nifi({ login: LOGIN });
const signInAs = (nifi: { readonly url: string }, change: object = {}) => ({ url: nifi.url, ...LOGIN, ...change });

describe('signing in', () => {
	it('opens a session in a cookie that scripts and other sites cannot use', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const browser = app.browser();
		const reply = await browser.signIn(nifi);
		expect(reply.status).toBe(201);
		expect(reply.body).toEqual({ key: expect.any(String), url: nifi.url, username: 'admin', nifi: expect.objectContaining({ version: '1.28.0' }) });
		const [cookie] = reply.headers.getSetCookie();
		expect(cookie).toMatch(/^nifi_analyzer_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict$/);
		expect(await browser.get('/session')).toMatchObject({ status: 200, body: reply.body });
	});

	it('never sends the password or the NiFi token back', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const browser = app.browser();
		const replies = [await browser.signIn(nifi), await browser.get('/session'), await browser.get('/app'), await browser.get('/status')];
		expect(JSON.stringify(replies.map(reply => [reply.body, [...reply.headers]]))).not.toContain(LOGIN.password);
	});

	it('works with an address copied from the browser', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const { status, body } = await app.browser().post('/session', signInAs(nifi, { url: `  ${nifi.url}/nifi/?processGroupId=root&componentIds= ` }));
		expect({ status, body }).toMatchObject({ status: 201, body: { url: nifi.url } });
	});

	it('works without a user for a NiFi that is not secured', async () => {
		const [nifi, app] = [await resources.nifi(), await startApp(resources)];
		expect(await app.browser().post('/session', { url: nifi.url })).toMatchObject({ status: 201, body: { username: '' } });
	});

	it('says what is wrong, in a way the page can act on', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const browser = app.browser();
		const attempt = async (change: object) => {
			const { status, body } = await browser.post('/session', signInAs(nifi, change));
			return [status, (body as { kind?: string }).kind];
		};
		expect(await attempt({ password: 'wrong' })).toEqual([401, 'credentials']);
		expect(await attempt({ url: '' })).toEqual([400, 'invalid']);
		expect(await attempt({ url: 'not an address' })).toEqual([400, expect.any(String)]);
		expect(await attempt({ username: 5 })).toEqual([400, 'invalid']);
		nifi.fail({ path: /access\/token/, body: '<html><title>Company login</title></html>', contentType: 'text/html' });
		expect(await attempt({})).toEqual([502, 'not-nifi']);
		expect(browser.cookies.size).toBe(0);
	});

	it('at a name NiFi 2 does not know itself by says so, instead of blaming the password', async () => {
		const [nifi, app] = [await resources.nifi({ login: LOGIN, version: '2.2.0' }), await startApp(resources)];
		nifi.fail({ path: /access\/token/, status: 400, body: '{\n"message":"Invalid SNI",\n"url":"https://127.0.0.1:8443/nifi-api/access/token",\n"status":"400"\n}', contentType: 'application/json' });
		expect((await app.browser().signIn(nifi)).body).toMatchObject({ kind: 'rejected-host' });
	});

	it('at an address that belongs to some other program says to check the address', async () => {
		const app = await startApp(resources);
		const { body } = await app.browser().post('/session', signInAs({ url: app.url }));
		expect(body).toMatchObject({ kind: 'not-nifi', error: expect.stringContaining('Check the address') });
	});

	it('is limited, so that passwords cannot be guessed', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const browser = app.browser();
		for (let i = 0; i < 10; i++) expect((await browser.signIn(nifi, { password: 'wrong' as typeof LOGIN.password })).status).toBe(401);
		const refused = await browser.signIn(nifi);
		expect(refused).toMatchObject({ status: 429, body: { kind: 'busy' } });
		expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
		expect(nifi.logins).toBe(10);
	});
});

describe('behind a proxy', () => {
	const viaProxy = { 'x-forwarded-for': '10.1.2.3', 'x-forwarded-proto': 'https', 'x-nifi-analyzer': '1', 'content-type': 'application/json' };

	it.each([[{ TRUST_PROXY: 'true' }, true], [{}, false]])('the address and protocol it reports count only when the settings say so: %o', async (settings, trusted) => {
		const [nifi, app] = [await secured(), await startApp(resources, settings as Readonly<Record<string, string>>)];
		const signIn = (address: string, change: object = {}) => app.browser().fetch('/api/session', {
			method: 'POST', headers: { ...viaProxy, 'x-forwarded-for': address }, body: JSON.stringify(signInAs(nifi, change)),
		});
		expect((await signIn('10.1.2.3')).headers.getSetCookie()[0]?.includes('; Secure')).toBe(trusted);
		for (let i = 0; i < 10; i++) await signIn('10.1.2.3', { password: 'wrong' });
		expect((await signIn('10.1.2.3')).status).toBe(429);
		expect((await signIn('10.9.9.9')).status).toBe(trusted ? 201 : 429);
	});
});

describe('a session', () => {
	it('of an older tab is not mixed up with a later sign-in in another tab', async () => {
		const [dev, prod, app] = [await secured(), await secured(), await startApp(resources)];
		const browser = app.browser();
		const first = (await browser.signIn(dev)).body;
		const second = (await browser.signIn(prod)).body;
		expect(second.key).not.toBe(first.key);
		const asTab = (key: string, method = 'GET', path = '/status') => browser.fetch(`/api${path}`, { method, headers: { 'x-nifi-analyzer': key } });

		expect(await asTab(first.key)).toMatchObject({ status: 401, body: { kind: 'signed-out', error: expect.stringContaining('another tab') } });
		expect(await asTab(first.key, 'POST', '/changes/some-change')).toMatchObject({ status: 401 });
		// Signing out in the old tab leaves the new one alone.
		expect(await asTab(first.key, 'DELETE', '/session')).toMatchObject({ status: 204 });
		expect(await asTab(second.key)).toMatchObject({ status: 200 });
		expect((await browser.get('/session')).body).toEqual(second);
	});

	it('does not stay open because a forgotten tab keeps looking for changes', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const browser = app.browser();
		await browser.signIn(nifi);
		const later = (hours: number) => vi.spyOn(Date, 'now').mockReturnValue(start + hours * 3_600_000);
		const start = Date.now();
		later(7);
		expect((await browser.get('/changes')).status).toBe(200);
		later(13);
		expect((await browser.get('/changes')).status).toBe(401);
		vi.restoreAllMocks();
	});

	it('ends when the user signs out, and the old cookie is worthless', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const browser = app.browser();
		await browser.signIn(nifi);
		const cookie = [...browser.cookies].map(pair => pair.join('=')).join('; ');
		expect((await browser.delete('/session')).status).toBe(204);
		expect(browser.cookies.size).toBe(0);
		expect(await app.browser().fetch('/api/session', { headers: { cookie } })).toMatchObject({ status: 401, body: { kind: 'signed-out' } });
	});

	it('is replaced when the same browser signs in again', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const browser = app.browser();
		await browser.signIn(nifi);
		const old = [...browser.cookies].map(pair => pair.join('=')).join('; ');
		await browser.signIn(nifi);
		expect((await browser.get('/session')).status).toBe(200);
		expect((await app.browser().fetch('/api/session', { headers: { cookie: old } })).status).toBe(401);
	});

	it('ends after twelve hours without use, but not while it is used', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const browser = app.browser();
		await browser.signIn(nifi);
		const HOUR_MS = 3_600_000;
		const start = Date.now();
		const clock = vi.spyOn(Date, 'now');
		try {
			for (const [hours, status] of [[11, 200], [22, 200], [35, 401], [35, 401]] as const) {
				clock.mockReturnValue(start + hours * HOUR_MS);
				expect((await browser.get('/session')).status).toBe(status);
			}
		} finally {
			clock.mockRestore();
		}
	});

	it.each(['/session', '/status', '/groups/root', '/processors/x/history', '/search?q=a', '/analyses', '/analyses/x', '/analyses/x/report', '/analyses/x/download', '/changes', '/mcp-token'])('is needed for %s', async path => {
		const app = await startApp(resources);
		expect(await app.browser().get(path)).toMatchObject({ status: 401, body: { kind: 'signed-out' } });
	});

	it('is needed to change anything', async () => {
		const browser = (await startApp(resources)).browser();
		const replies = [await browser.post('/analyses', {}), await browser.post('/analyses/x/query', { sql: 'SELECT 1' }), await browser.post('/changes/x', { decision: 'approve' }), await browser.post('/mcp-token'), await browser.delete('/analyses/x')];
		expect(replies.map(reply => reply.status)).toEqual([401, 401, 401, 401, 401]);
	});
});

describe('a request forged by another site', () => {
	it('is refused, because it lacks the header only the own page can set', async () => {
		const [nifi, app] = [await secured(), await startApp(resources)];
		const browser = app.browser();
		await browser.signIn(nifi);
		const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
		for (const path of ['/api/analyses', '/api/changes/x', '/api/mcp-token', '/api/session']) {
			expect(await browser.fetch(path, init)).toMatchObject({ status: 403, body: { kind: 'invalid' } });
		}
		expect((await browser.fetch('/api/session', { method: 'DELETE' })).status).toBe(403);
		expect((await browser.get('/session')).status).toBe(200);
	});

	it('does not get permission from the browser to read or send across sites', async () => {
		const app = await startApp(resources);
		const { headers } = await app.browser().fetch('/api/session', {
			method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-nifi-analyzer' },
		});
		expect(headers.get('access-control-allow-origin')).toBeNull();
	});
});
