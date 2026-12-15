import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { connectionOptions, type NiFiClient } from '../nifi/client.js';
import { describeError, NiFiError } from '../nifi/errors.js';
import type { AnalysisDetails, AnalysisInfo, AnalysisReport, AnalysisRequest, AnalysisStep, LogLine, TableInfo } from '../shared/api.js';
import type { AnalysisResult, AnalysisRunner } from './analyze.js';
import { analyzeInThread } from './thread.js';

export interface JobManagerOptions {
	readonly dataDir: string;
	readonly ttlMs: number;
	readonly maxParallel: number;
	/** Tests replace this to run without a thread. */
	readonly run?: AnalysisRunner;
}

/** The person has to wait or make room first. */
export class TooManyAnalyses extends Error {
	override readonly name = 'TooManyAnalyses';
}

export interface JobManager {
	/** Throws `TooManyAnalyses` when this user already has several that have not ended. */
	start(owner: string, client: NiFiClient, request: AnalysisRequest): AnalysisInfo;
	list(owner: string): AnalysisInfo[];
	get(owner: string, id: string, afterSeq?: number): AnalysisDetails | null;
	/** The database of a completed analysis. */
	filePath(owner: string, id: string): string | null;
	report(owner: string, id: string): AnalysisReport | null;
	tables(owner: string, id: string): readonly TableInfo[] | null;
	cancel(owner: string, id: string): boolean;
	remove(owner: string, id: string): boolean;
	/** Resolves once the analysis has ended, for whatever reason. */
	whenDone(owner: string, id: string): Promise<AnalysisDetails | null>;
	close(): void;
}

interface Job {
	readonly owner: string;
	readonly info: AnalysisInfo;
	readonly log: readonly LogLine[];
	readonly filePath: string;
	readonly abort: AbortController;
	readonly finished: Promise<void>;
	readonly result: Pick<AnalysisResult, 'report' | 'tables'> | null;
}

const FILE_PREFIX = 'analysis-';
const FILE_PATTERN = /^analysis-[0-9a-f-]{36}\.db(-journal|-wal|-shm)?$/;
const MAX_LOG_LINES = 1000;
const SWEEP_INTERVAL_MS = 60_000;
const MAX_UNFINISHED_PER_OWNER = 3;
const MAX_KEPT_PER_OWNER = 20;

export function createJobManager(options: JobManagerOptions): JobManager {
	mkdirSync(options.dataDir, { recursive: true });
	removeLeftovers(options.dataDir);

	const run = options.run ?? analyzeInThread;
	const jobs = new Map<string, Job>();
	const queue: Array<() => void> = [];
	let running = 0;

	const update = (id: string, change: (job: Job) => Partial<Pick<Job, 'info' | 'log' | 'result'>>): void => {
		const job = jobs.get(id);
		if (job) jobs.set(id, { ...job, ...change(job) });
	};
	const patch = (id: string, info: Partial<AnalysisInfo>): void => update(id, job => ({ info: { ...job.info, ...info } }));
	const log = (id: string, level: LogLine['level'], text: string): void => update(id, job => ({
		log: [...job.log.slice(1 - MAX_LOG_LINES), { seq: (job.log.at(-1)?.seq ?? 0) + 1, at: Date.now(), level, text }],
	}));

	const owned = (owner: string, id: string): Job | null => {
		const job = jobs.get(id);
		return job?.owner === owner ? job : null;
	};

	const completed = (owner: string, id: string): Job | null => {
		const job = owned(owner, id);
		return job?.info.state === 'completed' ? job : null;
	};

	async function waitForTurn(signal: AbortSignal): Promise<void> {
		if (running < options.maxParallel) {
			running++;
			return;
		}
		await new Promise<void>((resolve, reject) => {
			const leave = (): void => {
				queue.splice(queue.indexOf(proceed), 1);
				reject(new NiFiError('cancelled', 'Cancelled'));
			};
			// Once it has a slot, the run notices a cancellation itself.
			const proceed = (): void => {
				signal.removeEventListener('abort', leave);
				resolve();
			};
			queue.push(proceed);
			signal.addEventListener('abort', leave, { once: true });
		});
	}

	function releaseTurn(): void {
		const next = queue.shift();
		if (next) next();
		else running--;
	}

	async function execute(id: string, client: NiFiClient, request: AnalysisRequest, filePath: string, signal: AbortSignal): Promise<void> {
		await waitForTurn(signal);
		try {
			patch(id, { state: 'running' });
			const { summary, sizeBytes, report, tables } = await run({ connection: connectionOptions(client), request, filePath }, {
				onStep: (step, total) => patch(id, { step, done: 0, total }),
				onAdvance: (step, done, total) => patch(id, { step, done, total }),
				onMessage: (level, text) => log(id, level, text),
			}, signal);
			update(id, job => ({ info: { ...job.info, summary, sizeBytes }, result: { report, tables } }));
		} finally {
			releaseTurn();
		}
	}

	function settle(id: string, filePath: string, error: unknown, failed: boolean): void {
		const finishedAt = Date.now();
		const expiresAt = finishedAt + options.ttlMs;
		if (!failed) {
			log(id, 'info', 'Analysis completed');
			patch(id, { state: 'completed', finishedAt, expiresAt, step: null });
			return;
		}
		removeFile(filePath);
		const cancelled = error instanceof NiFiError && error.kind === 'cancelled';
		log(id, cancelled ? 'info' : 'error', cancelled ? 'Analysis cancelled' : describeError(error));
		patch(id, { state: cancelled ? 'cancelled' : 'failed', finishedAt, expiresAt, step: null, error: cancelled ? null : describeError(error) });
	}

	function remove(id: string): void {
		const job = jobs.get(id);
		if (!job) return;
		job.abort.abort();
		jobs.delete(id);
		// A run that is still stopping writes to the file until it has finished.
		void job.finished.then(() => removeFile(job.filePath));
	}

	/** Makes room for one more. Those that have not ended are never touched. */
	function forgetOldest(owner: string): void {
		const ended = [...jobs.values()].filter(job => job.owner === owner && job.info.finishedAt !== null);
		for (const job of ended.slice(0, Math.max(ended.length + 1 - MAX_KEPT_PER_OWNER, 0))) remove(job.info.id);
	}

	const sweeper = setInterval(() => {
		for (const [id, job] of jobs) {
			if (job.info.expiresAt !== null && job.info.expiresAt <= Date.now()) remove(id);
		}
	}, SWEEP_INTERVAL_MS);
	sweeper.unref();

	return {
		start(owner, client, request) {
			const unfinished = [...jobs.values()].filter(job => job.owner === owner && job.info.finishedAt === null);
			if (unfinished.length >= MAX_UNFINISHED_PER_OWNER) {
				throw new TooManyAnalyses(`You already have ${unfinished.length} analyses running or waiting. Wait for one to end, or cancel it.`);
			}
			forgetOldest(owner);
			const id = randomUUID();
			const filePath = path.join(options.dataDir, `${FILE_PREFIX}${id}.db`);
			const abort = new AbortController();
			const steps: AnalysisStep[] = ['connect', 'groups', 'metrics', 'bulletins', ...(request.provenanceEvents > 0 ? ['provenance' as const] : []), 'finish'];
			const info: AnalysisInfo = {
				id, state: 'queued', request, createdAt: Date.now(), finishedAt: null, expiresAt: null,
				step: null, steps, done: 0, total: null, summary: null, error: null, sizeBytes: null,
			};
			// Started in the next turn, so the job is registered before it reports progress.
			const finished = Promise.resolve()
				.then(() => execute(id, client, request, filePath, abort.signal))
				.then(() => settle(id, filePath, null, false), (error: unknown) => settle(id, filePath, error, true));
			jobs.set(id, { owner, info, log: [], filePath, abort, finished, result: null });
			return info;
		},
		list: owner => [...jobs.values()].filter(job => job.owner === owner).map(job => job.info).reverse(),
		get(owner, id, afterSeq = 0) {
			const job = owned(owner, id);
			return job && { ...job.info, log: job.log.filter(line => line.seq > afterSeq) };
		},
		filePath: (owner, id) => completed(owner, id)?.filePath ?? null,
		report: (owner, id) => completed(owner, id)?.result?.report ?? null,
		tables: (owner, id) => completed(owner, id)?.result?.tables ?? null,
		cancel(owner, id) {
			const job = owned(owner, id);
			if (!job || job.info.finishedAt !== null) return false;
			job.abort.abort();
			return true;
		},
		remove(owner, id) {
			if (!owned(owner, id)) return false;
			remove(id);
			return true;
		},
		async whenDone(owner, id) {
			await owned(owner, id)?.finished;
			return this.get(owner, id);
		},
		close() {
			clearInterval(sweeper);
			for (const id of [...jobs.keys()]) remove(id);
		},
	};
}

function removeFile(filePath: string): void {
	for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(`${filePath}${suffix}`, { force: true });
}

/** Databases of an earlier process can no longer be reached by anyone. Other files are left alone. */
function removeLeftovers(dataDir: string): void {
	for (const name of readdirSync(dataDir).filter(name => FILE_PATTERN.test(name))) {
		rmSync(path.join(dataDir, name), { force: true });
	}
}
