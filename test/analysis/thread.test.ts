import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CollectProgress } from '../../src/analysis/collect.js';
import { analyzeInThread } from '../../src/analysis/thread.js';
import { connectionOptions } from '../../src/nifi/client.js';
import { useResources } from '../support/cleanup.js';
import { clientFor, failureOf, LOGIN } from '../support/client.js';
import type { FakeNiFi } from '../support/fake-nifi.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();
const SILENT: CollectProgress = { onStep: () => undefined, onAdvance: () => undefined, onMessage: () => undefined };

function taskFor(nifi: FakeNiFi, change: { readonly groupId?: string; readonly directory?: string; readonly password?: string } = {}) {
	const directory = change.directory ?? resources.tempDir();
	const connection = connectionOptions(clientFor(nifi, { ...LOGIN, ...(change.password && { password: change.password }) }));
	return { directory, task: { connection, request: { groupId: change.groupId ?? 'root', provenanceEvents: 100 }, filePath: path.join(directory, 'a.db') } };
}

describe('an analysis in its own thread', () => {
	it('logs in by itself, reports progress, and brings back the report', async () => {
		const nifi = await resources.nifi({ login: LOGIN });
		addSampleFlow(nifi);
		const seen: string[] = [];
		const { task } = taskFor(nifi);
		const result = await analyzeInThread(task, {
			onStep: step => void seen.push(step), onAdvance: step => void seen.push(`${step}+`), onMessage: (_, text) => void seen.push(text),
		}, new AbortController().signal);
		expect(result).toMatchObject({ summary: { processors: 7, issues: 0 }, report: { totals: { processors: 7 } } });
		expect(result.report.findings.length).toBeGreaterThan(0);
		expect(result.tables.find(table => table.name === 'processors_info')).toMatchObject({ rows: 7 });
		expect(result.sizeBytes).toBeGreaterThan(0);
		expect(seen).toEqual(expect.arrayContaining(['connect', 'Connected to NiFi 1.28.0', 'groups', 'metrics', 'metrics+', 'provenance', 'finish']));
		expect(existsSync(task.filePath)).toBe(true);
	});

	it('passes on why it failed, in a form the server understands', async () => {
		const nifi = await resources.nifi({ login: LOGIN });
		expect(await failureOf(analyzeInThread(taskFor(nifi, { password: 'wrong' }).task, SILENT, new AbortController().signal))).toMatchObject({ name: 'NiFiError', kind: 'credentials' });
		expect(await failureOf(analyzeInThread(taskFor(nifi, { groupId: 'gone' }).task, SILENT, new AbortController().signal))).toMatchObject({ kind: 'not-found' });
		const { task } = taskFor(nifi);
		expect((await failureOf(analyzeInThread({ ...task, filePath: path.join(task.filePath, 'missing', 'a.db') }, SILENT, new AbortController().signal))).message).toContain('directory');
	});

	it('stops when it is cancelled, also before it has started', async () => {
		const nifi = await resources.nifi({ login: LOGIN });
		addSampleFlow(nifi);
		nifi.fail({ path: /bulletin/, delayMs: 60_000 });
		const abort = new AbortController();
		const failure = failureOf(analyzeInThread(taskFor(nifi).task, SILENT, abort.signal));
		await expect.poll(() => nifi.count('GET', /bulletin/), { timeout: 5000 }).toBe(1);
		abort.abort();
		expect(await failure).toMatchObject({ kind: 'cancelled' });
		expect(await failureOf(analyzeInThread(taskFor(nifi).task, SILENT, AbortSignal.abort()))).toMatchObject({ kind: 'cancelled' });
	});

	it('does not take the server down when it crashes', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		resources.defer(() => log.mockRestore());
		const nifi = await resources.nifi();
		const { task, directory } = taskFor(nifi);
		const broken = { ...task, connection: null } as unknown as typeof task;
		expect((await failureOf(analyzeInThread(broken, SILENT, new AbortController().signal))).message).toBeTruthy();
		expect(readdirSync(directory).length).toBeLessThanOrEqual(2);
	});
});
