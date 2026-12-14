import { describe, expect, it, vi } from 'vitest';
import { useResources } from '../support/cleanup.js';
import { connectDirectly } from '../support/mcp.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();

async function setUp() {
	const nifi = await resources.nifi();
	const ids = addSampleFlow(nifi);
	return { nifi, ids, ai: await connectDirectly(resources, nifi) };
}
const idIn = (text: string): string => /analysis_id ([0-9a-f-]{36})/.exec(text)?.[1] ?? '';

describe('analysing through an AI client', () => {
	it('finds what is wrong under a group, in one call', async () => {
		const { ai } = await setUp();
		const { text, isError } = await ai.call('nifi_analyze', { group: 'Deliver' });
		expect(isError).toBe(false);
		expect(text).toContain('# Analysis of Deliver');
		expect(text).toMatch(/1\. \[critical\] .*Slow enrich/);
		expect(text).toContain('## Busiest processors');
		expect((await ai.call('nifi_analysis_result', { analysis_id: idIn(text) })).text).toBe(text);
	});

	it('then answers questions in SQL, about the latest analysis unless told otherwise', async () => {
		const { ai } = await setUp();
		const first = idIn((await ai.call('nifi_analyze', { group: 'Deliver' })).text);
		await ai.call('nifi_analyze');
		const sql = 'SELECT count(*) AS n FROM processors_info';
		expect((await ai.call('nifi_query', { sql })).text).toBe('| n |\n|---|\n| 7 |');
		expect((await ai.call('nifi_query', { sql, analysis_id: first })).text).toBe('| n |\n|---|\n| 2 |');
		expect(await ai.call('nifi_query', { sql: 'DELETE FROM processors_info' })).toMatchObject({ isError: true });
		expect(await ai.call('nifi_query', { sql: 'SELECT x FROM processors_info' })).toMatchObject({ isError: true, text: expect.stringContaining('no such column: x') });
	});

	it('collects provenance only when asked to', async () => {
		const { nifi, ids, ai } = await setUp();
		nifi.provenance.add({ componentId: ids.tagId, eventId: 1, time: Date.now() - 1000 });
		const events = async (input: object): Promise<string | undefined> => {
			await ai.call('nifi_analyze', { group: 'Ingest', ...input });
			return (await ai.call('nifi_query', { sql: 'SELECT count(*) AS n FROM provenance_events' })).text.split('\n').at(-1);
		};
		expect(await events({})).toBe('| 0 |');
		expect(await events({ provenance_events: 10 })).toBe('| 1 |');
	});

	it('does not flood the model with rows or long values', async () => {
		const { ai } = await setUp();
		await ai.call('nifi_analyze');
		const { text } = await ai.call('nifi_query', { sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) SELECT i, printf('%.*c', 5000, 'x') AS long FROM n" });
		expect(text).toContain('Only the first 200 rows are shown.');
		expect(text.length).toBeLessThan(200 * 300);
	});

	it('explains the tables in short or in full', async () => {
		const { ai } = await setUp();
		await ai.call('nifi_analyze');
		expect((await ai.call('nifi_query_help')).text).toMatch(/^processors_info \(7 rows\): id, name, type/m);
		expect((await ai.call('nifi_query_help', { full: true })).text).toBe('# The guide');
	});

	it('says what to do when there is no analysis, or not this one', async () => {
		const { ai } = await setUp();
		for (const tool of ['nifi_analysis_result', 'nifi_query_help']) expect(await ai.call(tool)).toMatchObject({ isError: true, text: expect.stringContaining('Call nifi_analyze first.') });
		const analysis_id = '00000000-0000-4000-8000-00000000dead';
		expect(await ai.call('nifi_query', { sql: 'SELECT 1', analysis_id })).toMatchObject({ isError: true, text: expect.stringContaining('not available') });
		expect(await ai.call('nifi_analysis_result', { analysis_id })).toMatchObject({ isError: true, text: expect.stringContaining('no analysis with this id') });
	});

	it('passes on why an analysis failed or that it was cancelled', async () => {
		const { nifi, ai } = await setUp();
		nifi.fail({ path: /flow\/about/, status: 403, body: 'Not for you.', times: 1 });
		expect(await ai.call('nifi_analyze')).toMatchObject({ isError: true, text: expect.stringMatching(/^The analysis failed: .*Not for you\./) });
		nifi.recover();
		nifi.fail({ path: /bulletin/, delayMs: 60_000 });
		const answer = ai.call('nifi_analyze');
		await expect.poll(() => ai.jobs.list('owner')[0]?.state, { interval: 5 }).toBe('running');
		ai.jobs.cancel('owner', ai.jobs.list('owner')[0]?.id ?? '');
		expect((await answer).text).toBe('The analysis was cancelled.');
	});

	it('gives an answer before the client loses patience, and says how to keep waiting', async () => {
		const { nifi, ai } = await setUp();
		nifi.fail({ path: /bulletin/, delayMs: 600_000 });
		const setTimer = globalThis.setTimeout;
		const patience = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void, ms?: number, ...rest: []) => setTimer(work, ms === 45_000 ? 300 : ms, ...rest)) as typeof setTimeout);
		try {
			const { text, isError } = await ai.call('nifi_analyze');
			expect(isError).toBe(false);
			expect(text).toMatch(/^Still running \(\w+.*\)\. Call nifi_analysis_result with analysis_id [0-9a-f-]{36} to keep waiting\.$/);
		} finally {
			patience.mockRestore();
		}
	});
});
