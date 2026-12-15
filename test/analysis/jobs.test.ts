import { getEventListeners } from 'node:events';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyze } from '../../src/analysis/analyze.js';
import { createJobManager, TooManyAnalyses, type JobManager, type JobManagerOptions } from '../../src/analysis/jobs.js';
import type { AnalysisRequest } from '../../src/shared/api.js';
import { useResources } from '../support/cleanup.js';
import { clientFor } from '../support/client.js';
import type { FakeNiFi } from '../support/fake-nifi.js';
import { addSampleFlow } from '../support/sample-flow.js';

const resources = useResources();
const ANA = 'ana';
const BEN = 'ben';
const REQUEST: AnalysisRequest = { groupId: 'root', provenanceEvents: 0 };
const HOUR_MS = 3_600_000;

function manager(options: Partial<JobManagerOptions> = {}): { readonly jobs: JobManager; readonly dataDir: string } {
	const dataDir = options.dataDir ?? resources.tempDir();
	const jobs = createJobManager({ ttlMs: HOUR_MS, maxParallel: 2, run: analyze, ...options, dataDir });
	resources.defer(() => jobs.close());
	return { jobs, dataDir };
}

const state = (jobs: JobManager, id: string): string | undefined => jobs.get(ANA, id)?.state;
/** Keeps an analysis running until it is cancelled or NiFi recovers. */
const hold = (nifi: FakeNiFi): void => nifi.fail({ path: /bulletin/, delayMs: 60_000 });

afterEach(() => void vi.useRealTimers());

describe('an analysis in the background', () => {
	it('reports its progress and ends with a summary and a file', async () => {
		const nifi = await resources.nifi();
		addSampleFlow(nifi);
		const { jobs } = manager();
		const started = jobs.start(ANA, clientFor(nifi), { ...REQUEST, provenanceEvents: 10 });
		expect(started).toMatchObject({ state: 'queued', steps: ['connect', 'groups', 'metrics', 'bulletins', 'provenance', 'finish'], finishedAt: null });
		const done = await jobs.whenDone(ANA, started.id);
		expect(done).toMatchObject({ state: 'completed', step: null, error: null, summary: { processors: 7, issues: 0 } });
		expect(done?.sizeBytes).toBeGreaterThan(0);
		expect(done?.expiresAt).toBe((done?.finishedAt ?? 0) + HOUR_MS);
		expect(done?.log.map(line => line.text)).toEqual(['Connected to NiFi 1.28.0', 'Found 7 processors in 4 process groups', 'Analysis completed']);
		expect(existsSync(jobs.filePath(ANA, started.id) ?? '')).toBe(true);
		expect(jobs.report(ANA, started.id)?.totals.processors).toBe(7);
		expect(jobs.tables(ANA, started.id)?.map(table => table.name)).toContain('processors_info');
		expect([jobs.report(BEN, started.id), jobs.tables(BEN, started.id)]).toEqual([null, null]);
	});

	it('only sends the log lines that are new to the browser', async () => {
		const nifi = await resources.nifi();
		const { jobs } = manager();
		const { id } = jobs.start(ANA, clientFor(nifi), REQUEST);
		await jobs.whenDone(ANA, id);
		expect(jobs.get(ANA, id, 2)?.log.map(line => line.seq)).toEqual([3]);
	});

	it('skips the provenance step when none was asked for', async () => {
		const { jobs } = manager();
		expect(jobs.start(ANA, clientFor(await resources.nifi()), REQUEST).steps).not.toContain('provenance');
	});

	it('that fails says why and leaves no file', async () => {
		const nifi = await resources.nifi();
		const { jobs, dataDir } = manager();
		const { id } = jobs.start(ANA, clientFor(nifi), { ...REQUEST, groupId: 'gone' });
		const done = await jobs.whenDone(ANA, id);
		expect(done).toMatchObject({ state: 'failed', error: "Unable to find process group with id 'gone'.", summary: null });
		expect(done?.log.at(-1)).toMatchObject({ level: 'error' });
		expect(jobs.filePath(ANA, id)).toBeNull();
		expect(readdirSync(dataDir)).toEqual([]);
	});
});

describe('cancelling', () => {
	it('stops a running analysis and removes its file', async () => {
		const nifi = await resources.nifi();
		hold(nifi);
		const { jobs, dataDir } = manager();
		const { id } = jobs.start(ANA, clientFor(nifi), REQUEST);
		await expect.poll(() => jobs.get(ANA, id)?.step).toBe('bulletins');
		expect(jobs.cancel(ANA, id)).toBe(true);
		expect(await jobs.whenDone(ANA, id)).toMatchObject({ state: 'cancelled', error: null });
		expect(readdirSync(dataDir)).toEqual([]);
		expect(jobs.cancel(ANA, id)).toBe(false);
	});

	it('works for one that is still waiting, and does not cost the others their turn', async () => {
		const nifi = await resources.nifi();
		hold(nifi);
		const { jobs } = manager({ maxParallel: 1 });
		const client = clientFor(nifi);
		const [first, second, third] = [jobs.start(ANA, client, REQUEST), jobs.start(ANA, client, REQUEST), jobs.start(ANA, client, REQUEST)];
		await expect.poll(() => jobs.get(ANA, first.id)?.step).toBe('bulletins');
		expect([second, third].map(job => state(jobs, job.id))).toEqual(['queued', 'queued']);
		jobs.cancel(ANA, second.id);
		expect(await jobs.whenDone(ANA, second.id)).toMatchObject({ state: 'cancelled' });
		nifi.recover();
		jobs.cancel(ANA, first.id);
		expect(await jobs.whenDone(ANA, third.id)).toMatchObject({ state: 'completed' });
	});

	it('is not possible after the end, nor for something unknown', async () => {
		const { jobs } = manager();
		const { id } = jobs.start(ANA, clientFor(await resources.nifi()), REQUEST);
		await jobs.whenDone(ANA, id);
		expect(jobs.cancel(ANA, id)).toBe(false);
		expect(jobs.cancel(ANA, 'unknown')).toBe(false);
	});
});

describe('several analyses', () => {
	it('run at the same time without mixing their data', async () => {
		const [one, two] = [await resources.nifi(), await resources.nifi()];
		addSampleFlow(one);
		two.flow.addProcessor({ name: 'Only one' });
		const { jobs } = manager();
		const started = [jobs.start(ANA, clientFor(one), REQUEST), jobs.start(ANA, clientFor(two), REQUEST)];
		const done = await Promise.all(started.map(job => jobs.whenDone(ANA, job.id)));
		expect(done.map(job => job?.summary?.processors)).toEqual([7, 1]);
		expect(new Set(started.map(job => jobs.filePath(ANA, job.id))).size).toBe(2);
	});

	it('wait when too many are running, and start in order', async () => {
		const nifi = await resources.nifi();
		hold(nifi);
		const { jobs } = manager({ maxParallel: 1 });
		const ids = [1, 2].map(() => jobs.start(ANA, clientFor(nifi), REQUEST).id);
		await expect.poll(() => ids.map(id => state(jobs, id))).toEqual(['running', 'queued']);
		jobs.cancel(ANA, ids[0] ?? '');
		await expect.poll(() => ids.map(id => state(jobs, id))).toEqual(['cancelled', 'running']);
	});

	it('that had to wait leave nothing behind on their signal', async () => {
		const nifi = await resources.nifi();
		const listeners: number[] = [];
		const { jobs } = manager({
			maxParallel: 1,
			run: (task, progress, signal) => {
				listeners.push(getEventListeners(signal, 'abort').length);
				return analyze(task, progress, signal);
			},
		});
		const ids = [1, 2].map(() => jobs.start(ANA, clientFor(nifi), REQUEST).id);
		await expect.poll(() => ids.map(id => state(jobs, id))).toEqual(['completed', 'completed']);
		expect(listeners).toEqual([0, 0]);
	});

	it('are listed newest first, and only to their owner', async () => {
		const client = clientFor(await resources.nifi());
		const { jobs } = manager();
		const [first, second, foreign] = [jobs.start(ANA, client, REQUEST), jobs.start(ANA, client, REQUEST), jobs.start(BEN, client, REQUEST)];
		await Promise.all([jobs.whenDone(ANA, second.id), jobs.whenDone(BEN, foreign.id)]);
		expect(jobs.list(ANA).map(job => job.id)).toEqual([second.id, first.id]);
		expect([jobs.get(ANA, foreign.id), jobs.filePath(ANA, foreign.id), jobs.cancel(ANA, foreign.id), jobs.remove(ANA, foreign.id)]).toEqual([null, null, false, false]);
		expect(await jobs.whenDone(ANA, foreign.id)).toBeNull();
		expect(jobs.filePath(BEN, foreign.id)).not.toBeNull();
	});
});

describe('one user', () => {
	it('cannot start more than three at a time, which does not affect others', async () => {
		const nifi = await resources.nifi();
		hold(nifi);
		const { jobs } = manager();
		const client = clientFor(nifi);
		const [first] = [1, 2, 3].map(() => jobs.start(ANA, client, REQUEST).id);
		expect(() => jobs.start(ANA, client, REQUEST)).toThrow(TooManyAnalyses);
		expect(jobs.start(BEN, client, REQUEST).state).toBe('queued');
		jobs.cancel(ANA, first ?? '');
		await jobs.whenDone(ANA, first ?? '');
		expect(jobs.start(ANA, client, REQUEST).state).toBe('queued');
	});

	it('keeps the latest twenty results', async () => {
		const client = clientFor(await resources.nifi());
		const { jobs, dataDir } = manager();
		const ids: string[] = [];
		for (let i = 0; i < 22; i++) {
			const { id } = jobs.start(ANA, client, REQUEST);
			await jobs.whenDone(ANA, id);
			ids.push(id);
		}
		expect(jobs.list(ANA).map(job => job.id)).toEqual(ids.slice(2).reverse());
		await expect.poll(() => readdirSync(dataDir)).toHaveLength(20);
	});
});

describe('old results', () => {
	it('are removed on request, together with the file', async () => {
		const { jobs, dataDir } = manager();
		const { id } = jobs.start(ANA, clientFor(await resources.nifi()), REQUEST);
		await jobs.whenDone(ANA, id);
		expect(jobs.remove(ANA, id)).toBe(true);
		expect(jobs.get(ANA, id)).toBeNull();
		await expect.poll(() => readdirSync(dataDir)).toEqual([]);
	});

	it('are removed after their time, and not before', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
		const { jobs } = manager({ ttlMs: HOUR_MS });
		const { id } = jobs.start(ANA, clientFor(await resources.nifi()), REQUEST);
		await jobs.whenDone(ANA, id);
		vi.advanceTimersByTime(HOUR_MS - 60_000);
		expect(state(jobs, id)).toBe('completed');
		vi.advanceTimersByTime(120_000);
		expect(state(jobs, id)).toBeUndefined();
	});

	it('of an earlier run of the program are cleaned up, other files in the folder are not touched', () => {
		const dataDir = resources.tempDir();
		const leftover = 'analysis-0b7a3c52-1111-4222-8333-123456789abc.db';
		for (const name of [leftover, `${leftover}-journal`, 'llm.md', 'analysis-mine.db', 'output.db']) writeFileSync(path.join(dataDir, name), '');
		manager({ dataDir });
		expect(readdirSync(dataDir).toSorted()).toEqual(['analysis-mine.db', 'llm.md', 'output.db']);
	});

	it('and running analyses are gone after closing', async () => {
		const nifi = await resources.nifi();
		hold(nifi);
		const { jobs, dataDir } = manager();
		const { id } = jobs.start(ANA, clientFor(nifi), REQUEST);
		await expect.poll(() => jobs.get(ANA, id)?.step).toBe('bulletins');
		jobs.close();
		await expect.poll(() => readdirSync(dataDir)).toEqual([]);
	});
});
