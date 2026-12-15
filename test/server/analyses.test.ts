import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AnalysisDetails, AnalysisInfo, AnalysisReport, QueryHelp, SqlResult } from '../../src/shared/api.js';
import { startApp, type Browser } from '../support/app.js';
import { useResources } from '../support/cleanup.js';
import { rows } from '../support/database.js';
import type { FakeNiFi } from '../support/fake-nifi.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();

async function setUp() {
	const nifi = await resources.nifi();
	const ids = addSampleFlow(nifi);
	const app = await startApp(resources);
	const browser = app.browser();
	await browser.signIn(nifi);
	return { nifi, ids, app, browser };
}
const details = async (browser: Browser, id: string): Promise<AnalysisDetails> => (await browser.get(`/analyses/${id}`)).body as AnalysisDetails;
const start = async (browser: Browser, request: object = { provenanceEvents: 0 }): Promise<string> => ((await browser.post('/analyses', request)).body as AnalysisInfo).id;
async function analyse(browser: Browser, request?: object): Promise<string> {
	const id = await start(browser, request);
	await expect.poll(async () => (await details(browser, id)).state, { interval: 10, timeout: 10_000 }).toBe('completed');
	return id;
}
const hold = (nifi: FakeNiFi): void => nifi.fail({ path: /bulletin/, delayMs: 60_000 });

describe('an analysis started from the page', () => {
	it('runs in the background and can then be read, queried and downloaded', async () => {
		const { ids, browser } = await setUp();
		const started = await browser.post('/analyses', { groupId: ids.deliverId, provenanceEvents: 0 });
		expect(started).toMatchObject({ status: 202, body: { state: 'queued', request: { groupId: ids.deliverId, provenanceEvents: 0 } } });
		const { id } = started.body as AnalysisInfo;
		await expect.poll(async () => (await details(browser, id)).state, { interval: 10 }).toBe('completed');
		expect((await browser.get('/analyses')).body).toMatchObject([{ id, state: 'completed', summary: { groupName: 'Deliver', processors: 2 } }]);

		const report = (await browser.get(`/analyses/${id}/report`)).body as AnalysisReport;
		expect(report.findings.map(finding => finding.component.name)).toContain('Slow enrich');
		expect((await browser.get(`/analyses/${id}/processors/${ids.slowId}/history`)).body).toHaveLength(10);
		const help = (await browser.get(`/analyses/${id}/query-help`)).body as QueryHelp;
		expect(help.tables.map(table => table.name)).toContain('processors_info');
		expect(help.examples.length).toBeGreaterThan(0);

		const result = await browser.post(`/analyses/${id}/query`, { sql: 'SELECT name FROM processors_info ORDER BY name' });
		expect(result).toMatchObject({ status: 200, body: { columns: ['name'], rows: [['Audit log'], ['Slow enrich']], truncated: false } });
	});

	it('only sends the log lines that are new', async () => {
		const { browser } = await setUp();
		const id = await analyse(browser);
		const all = (await details(browser, id)).log;
		const later = (await browser.get(`/analyses/${id}?after=${all.at(-2)?.seq}`)).body as AnalysisDetails;
		expect(later.log).toEqual(all.slice(-1));
		expect((await browser.get(`/analyses/${id}?after=x`)).status).toBe(400);
	});

	it('can be downloaded as a database named after the group and the time', async () => {
		const { app, ids, browser } = await setUp();
		const id = await analyse(browser, { groupId: ids.deliverId, provenanceEvents: 0 });
		const response = await fetch(`${app.url}/api/analyses/${id}/download`, { headers: { cookie: [...browser.cookies].map(pair => pair.join('=')).join('; ') } });
		const { createdAt } = await details(browser, id);
		const time = new Date(createdAt).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
		expect(response.headers.get('content-disposition')?.replaceAll('"', '')).toBe(`attachment; filename=nifi-deliver-${time}.db`);
		const file = path.join(resources.tempDir(), 'downloaded.db');
		writeFileSync(file, Buffer.from(await response.arrayBuffer()));
		expect(rows(file, 'SELECT count(*) AS n FROM processors_info')).toEqual([{ n: 2 }]);
	});

	it('can be cancelled once, and deleted', async () => {
		const { nifi, browser } = await setUp();
		hold(nifi);
		const id = await start(browser);
		await expect.poll(() => nifi.count('GET', /bulletin/), { interval: 5 }).toBeGreaterThan(0);
		expect((await browser.get(`/analyses/${id}/report`)).status).toBe(404);
		expect((await browser.post(`/analyses/${id}/cancel`)).status).toBe(202);
		await expect.poll(async () => (await details(browser, id)).state, { interval: 5 }).toBe('cancelled');
		expect((await browser.post(`/analyses/${id}/cancel`)).status).toBe(409);
		expect((await browser.delete(`/analyses/${id}`)).status).toBe(204);
		expect((await browser.delete(`/analyses/${id}`)).status).toBe(404);
		expect((await browser.get('/analyses')).body).toEqual([]);
	});

	it.each([
		[{ provenanceEvents: -1 }], [{ provenanceEvents: 1_000_001 }], [{ provenanceEvents: 1.5 }], [{ provenanceHours: 0 }], [{ groupId: '' }], [{ provenanceEvents: '100' }],
	])('is refused with wrong options (%j)', async request => {
		const { browser } = await setUp();
		expect(await browser.post('/analyses', request)).toMatchObject({ status: 400, body: { kind: 'invalid', error: expect.stringMatching(/^\w+: /) } });
		expect((await browser.get('/analyses')).body).toEqual([]);
	});

	it('that does not exist is “not available any more” everywhere', async () => {
		const { browser } = await setUp();
		for (const path of ['', '/report', '/query-help', '/download', '/processors/x/history']) {
			expect(await browser.get(`/analyses/nope${path}`)).toMatchObject({ status: 404, body: { error: expect.stringContaining('not available any more') } });
		}
		expect((await browser.post('/analyses/nope/query', { sql: 'SELECT 1' })).status).toBe(404);
	});
});

describe('the SQL console', () => {
	it('cannot write, reports mistakes, and goes on working afterwards', async () => {
		const { browser } = await setUp();
		const id = await analyse(browser);
		const ask = (sql: string) => browser.post(`/analyses/${id}/query`, { sql });
		for (const sql of ['DELETE FROM processors_info', "ATTACH 'x.db' AS x", 'SELECT * FROM nowhere', '']) {
			expect(await ask(sql)).toMatchObject({ status: 400, body: { kind: 'invalid' } });
		}
		expect((await browser.post(`/analyses/${id}/query`, { sql: 'SELECT 1'.padEnd(50_001) })).status).toBe(400);
		expect(((await ask('SELECT count(*) FROM processors_info')).body as SqlResult).rows).toEqual([[7]]);
	});
});

describe('analyses of other people', () => {
	it('can neither be seen, read, stopped nor deleted', async () => {
		const { app, browser } = await setUp();
		const id = await analyse(browser);
		const stranger = app.browser();
		await stranger.signIn(await resources.nifi());
		expect((await stranger.get('/analyses')).body).toEqual([]);
		for (const path of ['', '/report', '/query-help', '/download']) expect((await stranger.get(`/analyses/${id}${path}`)).status).toBe(404);
		expect((await stranger.post(`/analyses/${id}/query`, { sql: 'SELECT 1' })).status).toBe(404);
		expect((await stranger.post(`/analyses/${id}/cancel`)).status).toBe(409);
		expect((await stranger.delete(`/analyses/${id}`)).status).toBe(404);
		expect((await details(browser, id)).state).toBe('completed');
	});

	it('are shared between the browsers of one user of the same NiFi', async () => {
		const { nifi, app, browser } = await setUp();
		const id = await analyse(browser);
		const laptop = app.browser();
		await laptop.signIn(nifi);
		expect((await laptop.get('/analyses')).body).toMatchObject([{ id }]);
	});
});
