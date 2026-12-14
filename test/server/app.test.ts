import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_ROOT } from '../../src/config.js';
import { startApp } from '../support/app.js';
import { useResources } from '../support/cleanup.js';

const resources = useResources();
const PASSWORD = 'test-only-llm-password';

/** Everything the server writes to its log while a test runs. */
function watchLog(): () => string {
	const written: string[] = [];
	const write = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => {
		written.push(String(chunk));
		return true;
	});
	resources.defer(() => write.mockRestore());
	return () => written.join('');
}

afterEach(() => void vi.restoreAllMocks());

describe('the server', () => {
	it('answers health checks without a session', async () => {
		const browser = (await startApp(resources)).browser();
		expect(await browser.fetch('/health')).toMatchObject({ status: 200, body: { status: 'ok' } });
	});

	it('tells the sign-in page its defaults', async () => {
		const browser = (await startApp(resources, { NIFI_URL: 'https://nifi.example:8443', NIFI_VERIFY_TLS: 'true', ANALYSIS_TTL_HOURS: '2' })).browser();
		expect((await browser.get('/app')).body).toEqual({
			version: expect.stringMatching(/^\d+\.\d+\.\d+/), defaultUrl: 'https://nifi.example:8443', verifyTlsByDefault: true,
			defaultProvenanceEvents: 10_000, maxProvenanceEvents: 1_000_000, analysisTtlHours: 2, approval: 'auto',
		});
	});

	it('answers unknown API addresses and malformed requests with JSON, not with a page', async () => {
		const browser = (await startApp(resources)).browser();
		expect(await browser.get('/nope')).toMatchObject({ status: 404, body: { error: 'There is nothing at this address.' } });
		const malformed = await browser.fetch('/api/session', { method: 'POST', headers: { 'x-nifi-analyzer': '1', 'content-type': 'application/json' }, body: '{"url":' });
		expect(malformed).toMatchObject({ status: 400, body: { kind: 'invalid' } });
		const huge = await browser.post('/session', { url: 'x'.repeat(1_100_000) });
		expect(huge).toMatchObject({ status: 413, body: { kind: 'invalid' } });
	});

	it('keeps the page from being framed or loading foreign scripts, and does not name its framework', async () => {
		const { headers } = await (await startApp(resources)).browser().fetch('/health');
		const policy = headers.get('content-security-policy') ?? '';
		expect(policy).toContain("default-src 'self'");
		expect(policy).toContain("script-src 'self';");
		expect(policy).toContain("frame-ancestors 'none'");
		// Over plain HTTP these would break the page.
		expect(policy).not.toContain('upgrade-insecure-requests');
		expect(headers.get('strict-transport-security')).toBeNull();
		expect(headers.get('x-powered-by')).toBeNull();
		expect(headers.get('x-content-type-options')).toBe('nosniff');
	});

	it('leaves the requests out of the log that the page repeats every few seconds, unless they fail', async () => {
		const log = watchLog();
		const browser = (await startApp(resources)).browser();
		await browser.fetch('/health');
		await browser.get('/status');
		await browser.get('/app');
		await expect.poll(log, { interval: 5 }).toContain('/api/app');
		expect(log()).not.toContain('/health');
		expect(log()).toContain('GET /api/status 401');
	});
});

describe('the guide for AI tools', () => {
	const save = (password: string | null, body: string): readonly [string, RequestInit] =>
		[`/update-llm${password === null ? '' : `?password=${encodeURIComponent(password)}`}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body }];

	it('can be read by everyone and replaced with the password', async () => {
		const app = await startApp(resources, { PASSWORD });
		const browser = app.browser();
		const builtIn = await browser.fetch('/llm.md');
		expect(builtIn.headers.get('content-type')).toContain('text/markdown');
		expect(builtIn.body).toBe(readFileSync(path.join(PROJECT_ROOT, 'llm.md'), 'utf8'));

		expect(await browser.fetch(...save(PASSWORD, '# Ours'))).toMatchObject({ status: 200, body: { success: true } });
		expect((await browser.fetch('/llm.md')).body).toBe('# Ours');
	});

	it('is not replaced without the right password or with nothing', async () => {
		const browser = (await startApp(resources, { PASSWORD })).browser();
		const before = (await browser.fetch('/llm.md')).body;
		expect((await browser.fetch(...save('wrong', 'x'))).status).toBe(401);
		expect((await browser.fetch(...save(null, 'x'))).status).toBe(401);
		expect((await browser.fetch(`/update-llm?password=${PASSWORD}&password=${PASSWORD}`, { method: 'POST', body: 'x' })).status).toBe(401);
		expect((await browser.fetch(...save(PASSWORD, '  \n'))).status).toBe(400);
		expect((await browser.fetch('/llm.md')).body).toBe(before);
	});

	it('cannot be replaced at all unless a password was set up', async () => {
		const browser = (await startApp(resources)).browser();
		expect((await browser.fetch(...save('', 'x'))).status).toBe(404);
		expect((await browser.fetch(...save('undefined', 'x'))).status).toBe(404);
	});

	it('does not let the password be guessed', async () => {
		const browser = (await startApp(resources, { PASSWORD })).browser();
		for (let i = 0; i < 10; i++) expect((await browser.fetch(...save(`guess ${i}`, 'x'))).status).toBe(401);
		expect((await browser.fetch(...save(PASSWORD, 'x'))).status).toBe(429);
	});

	it('keeps the password out of the log', async () => {
		const log = watchLog();
		const browser = (await startApp(resources, { PASSWORD })).browser();
		await browser.fetch(...save(PASSWORD, '# Ours'));
		await expect.poll(log, { interval: 5 }).toContain('/update-llm');
		expect(log()).not.toContain(PASSWORD);
	});
});
