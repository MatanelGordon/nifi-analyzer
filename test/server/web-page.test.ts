import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Config from '../../src/config.js';
import type * as AppSupport from '../support/app.js';
import { useResources } from '../support/cleanup.js';

const resources = useResources();

/** The application as if it were installed in this folder. */
async function installedIn(root: string) {
	vi.resetModules();
	vi.doMock('../../src/config.js', async original => ({ ...await original<typeof Config>(), PROJECT_ROOT: root }));
	const { startApp } = await import('../support/app.js') as typeof AppSupport;
	return (await startApp(resources)).browser();
}

function withPage(root = resources.tempDir()): string {
	mkdirSync(path.join(root, 'dist', 'web', 'assets'), { recursive: true });
	writeFileSync(path.join(root, 'dist', 'web', 'index.html'), '<title>NiFi Analyzer</title>');
	writeFileSync(path.join(root, 'dist', 'web', 'assets', 'index-a1b2c3.js'), 'export {};');
	writeFileSync(path.join(root, 'secret.txt'), 'secret');
	return root;
}

afterEach(() => {
	vi.doUnmock('../../src/config.js');
	vi.resetModules();
});

describe('the web page', () => {
	it('comes for every address of the page, so that reloading works', async () => {
		const browser = await installedIn(withPage());
		for (const address of ['/', '/flow', '/analyses/some-id/report', '/flow/some-group?select=x']) {
			const { status, headers, body } = await browser.fetch(address);
			expect([status, headers.get('cache-control'), body]).toEqual([200, 'no-cache', '<title>NiFi Analyzer</title>']);
		}
	});

	it('comes from a folder whose path has a hidden one in it, too', async () => {
		const browser = await installedIn(withPage(path.join(resources.tempDir(), '.local', 'app')));
		expect((await browser.fetch('/analyses')).status).toBe(200);
		expect((await browser.fetch('/assets/index-a1b2c3.js')).status).toBe(200);
	});

	it('is cached only in the parts that never change', async () => {
		const { status, headers } = await (await installedIn(withPage())).fetch('/assets/index-a1b2c3.js');
		expect([status, headers.get('cache-control')]).toEqual([200, 'public, max-age=31536000, immutable']);
	});

	it('does not stand in for missing files or the API', async () => {
		const browser = await installedIn(withPage());
		expect((await browser.fetch('/assets/index-old.js')).status).toBe(404);
		expect((await browser.fetch('/api/nope')).headers.get('content-type')).toContain('json');
		expect(JSON.stringify((await browser.fetch('/..%2f..%2fsecret.txt')).body)).not.toContain('"secret"');
	});

	it('that was not built says how to build it', async () => {
		const browser = await installedIn(resources.tempDir());
		expect(await browser.fetch('/')).toMatchObject({ status: 503, body: expect.stringContaining('pnpm build') });
		expect((await browser.fetch('/health')).status).toBe(200);
	});
});
