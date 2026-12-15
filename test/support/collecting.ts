import path from 'node:path';
import { collect, type CollectOptions, type CollectProgress, type CollectSummary } from '../../src/analysis/collect.js';
import { createStore } from '../../src/analysis/store.js';
import type { NiFiClient } from '../../src/nifi/client.js';

export interface Collected {
	readonly filePath: string;
	readonly summary: CollectSummary;
	readonly steps: readonly string[];
	readonly messages: ReadonlyArray<{ readonly level: string; readonly text: string }>;
}

type Options = Partial<Omit<CollectOptions, 'provenance'>> & { readonly events?: number; readonly sinceHours?: number; readonly maxEventsTotal?: number };

/** Runs the collector as an analysis does, into a database in `directory`. */
export async function collectInto(directory: string, client: NiFiClient, options: Options = {}): Promise<Collected> {
	const filePath = path.join(directory, 'analysis.db');
	const { events = 100, sinceHours, maxEventsTotal, groupId = 'root', hasRoom, signal } = options;
	const store = createStore(filePath);
	const { steps, messages, progress } = recordProgress();
	try {
		const summary = await collect(client, store, {
			groupId, signal, hasRoom, provenance: { maxEventsPerProcessor: events, sinceHours, ...(maxEventsTotal !== undefined && { maxEventsTotal }) },
		}, progress);
		store.finish();
		return { filePath, summary, steps, messages };
	} catch (error) {
		store.abandon();
		throw error;
	}
}

function recordProgress() {
	const steps: string[] = [];
	const messages: Array<{ level: string; text: string }> = [];
	const progress: CollectProgress = {
		onStep: step => void steps.push(step),
		onAdvance: () => undefined,
		onMessage: (level, text) => void messages.push({ level, text }),
	};
	return { steps, messages, progress };
}
