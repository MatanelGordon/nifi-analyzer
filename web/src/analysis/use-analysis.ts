import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { RequestError } from '../request.js';
import type { AnalysisDetails, LogLine } from '../types.js';

const EVERY_MS = 1000;
const RETRY_MS = 4000;
const isOver = (details: AnalysisDetails): boolean => details.state !== 'queued' && details.state !== 'running';
/** A missing analysis or a sign-out does not change by asking again; a busy or unreachable server can. */
const isWorthRetrying = (error: unknown): boolean =>
	!(error instanceof RequestError) || error.status === 0 || error.status >= 500;

export interface AnalysisProgress { readonly details: AnalysisDetails | null; readonly log: readonly LogLine[]; readonly error: Error | null }

/** Follows one analysis until it ends. Each request only asks for the log lines that are new. */
export function useAnalysis(analysisId: string, onFinished: () => void): AnalysisProgress {
	const [progress, setProgress] = useState<AnalysisProgress>({ details: null, log: [], error: null });
	const finished = useRef(onFinished);
	useEffect(() => {
		finished.current = onFinished;
	});

	useEffect(() => {
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout>;
		let lastSeq = 0;
		let wasRunning = false;
		const run = async (isRepeat = false): Promise<void> => {
			try {
				const details = await api.analysis(analysisId, lastSeq, controller.signal, isRepeat);
				if (controller.signal.aborted) return;
				lastSeq = details.log.at(-1)?.seq ?? lastSeq;
				setProgress(previous => ({ details, log: [...previous.log, ...details.log], error: null }));
				if (isOver(details)) {
					if (wasRunning) finished.current();
					return;
				}
				wasRunning = true;
				timer = setTimeout(() => void run(true), EVERY_MS);
			} catch (error) {
				if (controller.signal.aborted) return;
				setProgress(previous => ({ ...previous, error: error instanceof Error ? error : new Error(String(error)) }));
				if (isWorthRetrying(error)) timer = setTimeout(() => void run(true), RETRY_MS);
			}
		};
		setProgress({ details: null, log: [], error: null });
		void run();
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [analysisId]);

	return progress;
}
