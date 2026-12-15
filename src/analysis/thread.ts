import { Worker } from 'node:worker_threads';
import { NiFiError, type NiFiErrorKind } from '../nifi/errors.js';
import type { AnalysisResult, AnalysisRunner } from './analyze.js';
import type { CollectStep } from './collect.js';

/** What the thread tells the main one. */
export type ThreadMessage =
	| { readonly type: 'step'; readonly step: CollectStep; readonly total: number | null }
	| { readonly type: 'advance'; readonly step: CollectStep; readonly done: number; readonly total: number }
	| { readonly type: 'message'; readonly level: 'info' | 'warning'; readonly text: string }
	| { readonly type: 'done'; readonly result: AnalysisResult }
	| { readonly type: 'failed'; readonly message: string; readonly kind: NiFiErrorKind | null };

/** The only thing the main thread tells the other one after the start. */
export const CANCEL = 'cancel';

const ENTRY = new URL(import.meta.url.endsWith('.ts') ? './thread-entry.dev.mjs' : './thread-entry.js', import.meta.url);
/** Enough for flows with thousands of processors. A larger need ends the analysis, not the server. */
const MAX_MEMORY_MB = 2048;
const PATIENCE_AFTER_CANCEL_MS = 10_000;

/**
 * Runs an analysis in a thread of its own. Writing to the database, creating its indexes and
 * reading the report block the thread they run in, for minutes when there are many events.
 * In the main thread that would stop the page for everybody.
 */
export const analyzeInThread: AnalysisRunner = (task, progress, signal) => new Promise((resolve, reject) => {
	const worker = new Worker(ENTRY, {
		workerData: task,
		resourceLimits: { maxOldGenerationSizeMb: MAX_MEMORY_MB },
		execArgv: [],
	});
	let giveUp: NodeJS.Timeout | undefined;
	const cancel = (): void => {
		worker.postMessage(CANCEL);
		giveUp = setTimeout(() => void worker.terminate(), PATIENCE_AFTER_CANCEL_MS);
	};
	let outcome = (): void => reject(new Error('The analysis stopped unexpectedly. The server may have run out of memory.'));
	let isDone = false;

	worker.on('message', (message: ThreadMessage) => {
		switch (message.type) {
			case 'step': return progress.onStep(message.step, message.total);
			case 'advance': return progress.onAdvance(message.step, message.done, message.total);
			case 'message': return progress.onMessage(message.level, message.text);
			case 'done':
				isDone = true;
				outcome = () => resolve(message.result);
				return undefined;
			case 'failed': outcome = () => reject(message.kind ? new NiFiError(message.kind, message.message) : new Error(message.message)); return undefined;
		}
	});
	worker.on('error', error => {
		console.error('Analysis thread failed:', error);
		outcome = () => reject(new Error(isOutOfMemory(error) ? 'The analysis needed too much memory. Analyse a smaller group.' : 'The analysis failed. The server log has the details.'));
	});
	// Only now has the thread let go of the file.
	worker.on('exit', () => {
		clearTimeout(giveUp);
		signal.removeEventListener('abort', cancel);
		// A cancel that comes after the last step is too late to throw the result away.
		if (signal.aborted && !isDone) reject(new NiFiError('cancelled', 'Cancelled'));
		else outcome();
	});
	signal.addEventListener('abort', cancel, { once: true });
	if (signal.aborted) cancel();
});

function isOutOfMemory(error: unknown): boolean {
	return (error as { code?: unknown }).code === 'ERR_WORKER_OUT_OF_MEMORY';
}
