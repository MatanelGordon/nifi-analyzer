import type { NiFiClient } from '../nifi/client.js';
import { describeError, NiFiError } from '../nifi/errors.js';
import { mapLimit } from '../nifi/limiter.js';
import type { GroupFlow, Processor } from '../nifi/model.js';
import { streamProvenance } from '../nifi/provenance.js';
import { getBulletins, getCluster, getGroupFlow, getInfo, getStatusHistory } from '../nifi/reads.js';
import type { AnalysisStore, Issue } from './store.js';

export interface CollectOptions {
	readonly groupId: string;
	readonly provenance: {
		/** 0 turns provenance off. */
		readonly maxEventsPerProcessor: number;
		readonly sinceHours?: number | undefined;
		readonly maxEventsTotal?: number;
	};
	/** Whether the disk can take more. Asked before every page of events. */
	readonly hasRoom?: (() => boolean) | undefined;
	readonly signal?: AbortSignal | undefined;
}

export type CollectStep = 'connect' | 'groups' | 'metrics' | 'bulletins' | 'provenance' | 'finish';

export interface CollectProgress {
	onStep(step: CollectStep, total: number | null): void;
	onAdvance(step: CollectStep, done: number, total: number): void;
	onMessage(level: 'info' | 'warning', text: string): void;
}

export interface CollectSummary {
	readonly groupName: string;
	readonly groups: number;
	readonly processors: number;
	readonly connections: number;
	readonly events: number;
	readonly issues: number;
}

const GROUP_CONCURRENCY = 4;
const METRICS_CONCURRENCY = 6;
/** Provenance searches are the heaviest thing one can ask of NiFi, so keep them few. */
const PROVENANCE_CONCURRENCY = 2;
const MAX_BULLETINS = 1000;
/** Each of these already includes the client's own retries. */
const MAX_OUTAGES_IN_A_ROW = 10;
/** About 2 GB with twenty attributes per event. More takes hours to read and to query. */
const DEFAULT_MAX_EVENTS_TOTAL = 500_000;

/**
 * Reads the flow under one process group into the store.
 *
 * Only losing the connection or the starting group ends the run, and once everything but the
 * events has been read, not even that. Anything else that cannot be read becomes an issue in
 * the result, and the run goes on.
 */
export async function collect(client: NiFiClient, store: AnalysisStore, options: CollectOptions, progress: CollectProgress): Promise<CollectSummary> {
	const { signal } = options;
	let issues = 0;
	const report = (issue: Issue): void => {
		issues++;
		store.saveIssue(issue);
		progress.onMessage('warning', `${issue.componentName ?? issue.step}: ${issue.message}`);
	};

	const bestEffort = createBestEffort(signal);
	progress.onStep('connect', null);
	const [info, cluster] = [await getInfo(client, { signal }), await getCluster(client, { signal })];
	progress.onMessage('info', `Connected to NiFi ${info.version}${cluster.clustered ? `, cluster with ${cluster.connectedNodes} of ${cluster.totalNodes} nodes connected` : ''}`);
	if (cluster.clustered && cluster.connectedNodes < cluster.totalNodes) {
		report({ step: 'groups', componentId: null, componentName: 'Cluster', message: `Only ${cluster.connectedNodes} of ${cluster.totalNodes} nodes are connected. Data from the others is missing.` });
	}

	progress.onStep('groups', null);
	const root = await getGroupFlow(client, options.groupId, { signal }, problem => report({ step: 'groups', ...problem }));
	store.saveInfo({
		nifi_url: client.url, nifi_version: info.version, nifi_timezone: info.timezone,
		clustered: String(cluster.clustered), nodes_connected: cluster.connectedNodes, nodes_total: cluster.totalNodes,
		group_id: root.id, group_name: root.name, started_at: new Date().toISOString(),
		provenance_events_per_processor: options.provenance.maxEventsPerProcessor,
	});
	const run: Run = { client, store, report, progress, signal, bestEffort };
	const flows = await walkGroups(run, root);
	const processors = flows.flatMap(flow => flow.processors);
	const hidden = processors.filter(processor => !processor.readable);
	if (hidden.length > 0) {
		report({ step: 'groups', componentId: null, componentName: 'Permissions', message: `${hidden.length} processors are hidden from this NiFi user. Their names and settings are missing.` });
	}
	progress.onMessage('info', `Found ${processors.length} processors in ${flows.length} process groups`);

	await collectMetrics(run, processors);
	await collectBulletins(run, flows);
	const events = await collectProvenance(run, processors, options);

	progress.onStep('finish', null);
	const summary: CollectSummary = {
		groupName: root.name,
		groups: flows.length,
		processors: processors.length,
		connections: flows.reduce((sum, flow) => sum + flow.connections.length, 0),
		events,
		issues,
	};
	store.saveInfo({ finished_at: new Date().toISOString() });
	return summary;
}

interface Run {
	readonly client: NiFiClient;
	readonly store: AnalysisStore;
	readonly report: (issue: Issue) => void;
	readonly progress: CollectProgress;
	readonly signal: AbortSignal | undefined;
	readonly bestEffort: BestEffort;
}

async function walkGroups({ client, store, report, progress, signal, bestEffort }: Run, root: GroupFlow): Promise<GroupFlow[]> {
	const flows: GroupFlow[] = [];
	const once = createRepeatFilter(report);
	let level: readonly GroupFlow[] = [once(root)];
	let known = 1;
	// Level by level, so a parent is always stored before its children.
	while (level.length > 0) {
		for (const flow of level) {
			store.saveGroup(flow);
			flows.push(flow);
		}
		const children = level.flatMap(flow => flow.groups);
		known += children.length;
		progress.onAdvance('groups', flows.length, known);
		const loaded = await mapLimit(children, GROUP_CONCURRENCY, child =>
			bestEffort(() => getGroupFlow(client, child.id, { signal }, problem => report({ step: 'groups', ...problem })), message =>
				report({ step: 'groups', componentId: child.id, componentName: child.name, message }))
		);
		level = loaded.filter(flow => flow !== null).map(once);
	}
	return flows;
}

/**
 * Reading a large flow takes a while, and somebody may move a component meanwhile. Then NiFi lists it
 * in its old and in its new group. It stays where it was found first, so that it counts only once.
 */
function createRepeatFilter(report: (issue: Issue) => void): (flow: GroupFlow) => GroupFlow {
	const seen = new Set<string>();
	const isNew = ({ id, name }: { readonly id: string; readonly name: string }): boolean => {
		if (!seen.has(id)) {
			seen.add(id);
			return true;
		}
		report({ step: 'groups', componentId: id, componentName: name, message: 'It was moved while the flow was being read. It is listed in the group where it was found first.' });
		return false;
	};
	// Moves along with what it belongs to, which is reported already.
	const isFirst = ({ id }: { readonly id: string }): boolean => {
		if (seen.has(id)) return false;
		seen.add(id);
		return true;
	};
	return flow => {
		seen.add(flow.id);
		return {
			...flow,
			groups: flow.groups.filter(isNew),
			processors: flow.processors.filter(isNew),
			ports: flow.ports.filter(isFirst),
			funnels: flow.funnels.filter(isFirst),
			remoteGroups: flow.remoteGroups.filter(isFirst),
			connections: flow.connections.filter(isFirst),
		};
	};
}

async function collectMetrics({ client, store, report, progress, signal, bestEffort }: Run, processors: readonly Processor[]): Promise<void> {
	progress.onStep('metrics', processors.length);
	let done = 0;
	await mapLimit(processors, METRICS_CONCURRENCY, async processor => {
		await bestEffort(async () => {
			store.saveHistory(processor.id, await getStatusHistory(client, processor.id, { signal }));
		}, message => report({ step: 'metrics', componentId: processor.id, componentName: processor.name, message }));
		progress.onAdvance('metrics', ++done, processors.length);
	});
}

async function collectBulletins({ client, store, report, progress, signal, bestEffort }: Run, flows: readonly GroupFlow[]): Promise<void> {
	progress.onStep('bulletins', null);
	const groupIds = new Set(flows.map(flow => flow.id));
	await bestEffort(async () => {
		const bulletins = await getBulletins(client, { limit: MAX_BULLETINS }, { signal });
		store.saveBulletins(bulletins.filter(bulletin => bulletin.groupId === null || groupIds.has(bulletin.groupId)));
	}, message => report({ step: 'bulletins', componentId: null, componentName: 'Bulletins', message }));
}

async function collectProvenance({ client, store, report, progress, signal, bestEffort }: Run, processors: readonly Processor[], options: CollectOptions): Promise<number> {
	const { maxEventsPerProcessor, sinceHours, maxEventsTotal = DEFAULT_MAX_EVENTS_TOTAL } = options.provenance;
	const hasRoom = options.hasRoom ?? (() => true);
	if (maxEventsPerProcessor <= 0) return 0;

	progress.onStep('provenance', processors.length);
	const since = sinceHours === undefined ? undefined : Date.now() - sinceHours * 3_600_000;
	let total = 0;
	let done = 0;
	let forbidden = false;
	let stopped = false;
	const stop = (reason: string): void => {
		if (!stopped) report({ step: 'provenance', componentId: null, componentName: 'Provenance', message: `Stopped after ${total.toLocaleString('en-US')} events ${reason}` });
		stopped = true;
	};

	const readAll = mapLimit(processors, PROVENANCE_CONCURRENCY, async processor => {
		if (!forbidden && !stopped) {
			await bestEffort(async () => {
				const query = { componentId: processor.id, maxResults: maxEventsPerProcessor, ...(since !== undefined && { since }) };
				const onIncomplete = (reason: string): void => report({
					step: 'provenance', componentId: processor.id, componentName: processor.name, message: `The events of some cluster nodes are missing. ${reason}`,
				});
				for await (const events of streamProvenance(client, query, { signal, onIncomplete })) {
					if (stopped) return;
					if (!hasRoom()) return stop('because the disk is nearly full.');
					total += store.saveProvenance(events);
					if (total >= maxEventsTotal) return stop('to protect the disk. Analyse a smaller group or lower the limit per processor.');
				}
			}, (message, error) => {
				// Without the policy every processor fails the same way, so say it once and stop.
				const denied = error instanceof NiFiError && error.kind === 'forbidden';
				if (denied && forbidden) return;
				forbidden ||= denied;
				report(denied
					? { step: 'provenance', componentId: null, componentName: 'Provenance', message: `This NiFi user may not read provenance ("query provenance" and "view provenance" policies). ${message}` }
					: { step: 'provenance', componentId: processor.id, componentName: processor.name, message });
			});
		}
		progress.onAdvance('provenance', ++done, processors.length);
	});
	await readAll.catch((error: unknown) => {
		if (signal?.aborted) throw error;
		// Everything else has been read by now and is worth keeping.
		stop(`because the rest could not be read. ${describeError(error)}`);
	});
	return total;
}

type BestEffort = <T>(read: () => Promise<T>, onFailure: (message: string, error: unknown) => void) => Promise<T | null>;

/**
 * Runs reads that may fail. Three things still end the run: cancelling, a login that
 * stopped working, and NiFi going away, because waiting for a timeout on every single
 * processor would take hours.
 */
function createBestEffort(signal: AbortSignal | undefined): BestEffort {
	let outages = 0;
	return async (read, onFailure) => {
		try {
			signal?.throwIfAborted();
			const result = await read();
			outages = 0;
			return result;
		} catch (error) {
			if (signal?.aborted) throw new NiFiError('cancelled', 'Cancelled');
			if (error instanceof NiFiError && error.kind === 'credentials') throw error;
			outages = isOutage(error) ? outages + 1 : 0;
			if (outages >= MAX_OUTAGES_IN_A_ROW) {
				throw new NiFiError('unreachable', `NiFi stopped answering during the analysis. ${describeError(error)}`);
			}
			onFailure(describeError(error), error);
			return null;
		}
	};
}

function isOutage(error: unknown): boolean {
	return error instanceof NiFiError && (error.kind === 'unreachable' || error.kind === 'timeout');
}
