/** Runs in the thread that `thread.ts` starts: one analysis, then it ends. */
import { parentPort, workerData } from 'node:worker_threads';
import { describeError, NiFiError } from '../nifi/errors.js';
import { analyze, type AnalysisTask } from './analyze.js';
import { CANCEL, type ThreadMessage } from './thread.js';

const tell = (message: ThreadMessage): void => parentPort?.postMessage(message);

const abort = new AbortController();
parentPort?.on('message', message => {
	if (message === CANCEL) abort.abort();
});

try {
	const result = await analyze(workerData as AnalysisTask, {
		onStep: (step, total) => tell({ type: 'step', step, total }),
		onAdvance: (step, done, total) => tell({ type: 'advance', step, done, total }),
		onMessage: (level, text) => tell({ type: 'message', level, text }),
	}, abort.signal);
	tell({ type: 'done', result });
} catch (error) {
	tell({ type: 'failed', message: describeError(error), kind: error instanceof NiFiError ? error.kind : null });
} finally {
	// Open connections to NiFi would keep the thread alive. This ends only the thread.
	process.exit();
}
