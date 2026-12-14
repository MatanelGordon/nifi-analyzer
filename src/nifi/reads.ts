import { SMALL_ANSWER_BYTES, type NiFiClient, type RequestOptions } from './client.js';
import type { BulletinEntityDto, GroupFlowResponse, StatusHistoryResponse } from './dto.js';
import { NiFiError, notNiFi } from './errors.js';
import type { Bulletin, ClusterInfo, FlowStatus, GroupFlow, NiFiInfo, SearchHit, StatusHistory } from './model.js';
import { toBulletins, toGroupFlow, toStatusHistory, type OnLeftOut } from './normalize.js';

type ReadOptions = Omit<RequestOptions, 'query'>;

export async function getInfo(client: NiFiClient, options?: ReadOptions): Promise<NiFiInfo> {
	const { about } = await client.get<{ about?: { version?: string; timezone?: string } }>('/flow/about', { ...options, maxBytes: SMALL_ANSWER_BYTES }).catch((error: unknown) => {
		// Every NiFi has this address, so without it some other program answered.
		throw error instanceof NiFiError && error.kind === 'not-found' ? notNiFi(new URL(client.url).host, error.status) : error;
	});
	const version = about?.version ?? 'unknown';
	return { version, majorVersion: Number.parseInt(version, 10) || 1, timezone: about?.timezone ?? 'UTC' };
}

export async function getCluster(client: NiFiClient, options?: ReadOptions): Promise<ClusterInfo> {
	const { clusterSummary } = await client.get<{
		clusterSummary?: { clustered?: boolean; connectedNodeCount?: number; totalNodeCount?: number };
	}>('/flow/cluster/summary', options);
	return {
		clustered: clusterSummary?.clustered ?? false,
		connectedNodes: clusterSummary?.connectedNodeCount ?? 0,
		totalNodes: clusterSummary?.totalNodeCount ?? 0,
	};
}

export async function getFlowStatus(client: NiFiClient, options?: ReadOptions): Promise<FlowStatus> {
	const { controllerStatus: s } = await client.get<{
		controllerStatus?: {
			activeThreadCount?: number; flowFilesQueued?: number; bytesQueued?: number;
			runningCount?: number; stoppedCount?: number; invalidCount?: number; disabledCount?: number;
		};
	}>('/flow/status', options);
	return {
		activeThreads: s?.activeThreadCount ?? 0,
		queuedCount: s?.flowFilesQueued ?? 0,
		queuedBytes: s?.bytesQueued ?? 0,
		running: s?.runningCount ?? 0,
		stopped: s?.stoppedCount ?? 0,
		invalid: s?.invalidCount ?? 0,
		disabled: s?.disabledCount ?? 0,
	};
}

/** Everything directly inside one process group, with live numbers. `root` is accepted as an id. */
export async function getGroupFlow(client: NiFiClient, groupId: string, options?: ReadOptions, onLeftOut?: OnLeftOut): Promise<GroupFlow> {
	const flow = toGroupFlow(await client.get<GroupFlowResponse>(`/flow/process-groups/${encodeURIComponent(groupId)}`, options), onLeftOut);
	if (!flow.id) throw new NiFiError('server', 'NiFi answered without the process group that was asked for.');
	return flow;
}

export async function getStatusHistory(client: NiFiClient, processorId: string, options?: ReadOptions): Promise<StatusHistory> {
	return toStatusHistory(await client.get<StatusHistoryResponse>(`/flow/processors/${encodeURIComponent(processorId)}/status/history`, options));
}

export async function getBulletins(
	client: NiFiClient,
	query: { readonly limit: number; readonly groupId?: string; readonly sourceId?: string },
	options?: ReadOptions
): Promise<Bulletin[]> {
	const { bulletinBoard } = await client.get<{ bulletinBoard?: { bulletins?: BulletinEntityDto[] } }>('/flow/bulletin-board', { ...options, query });
	return toBulletins(bulletinBoard?.bulletins);
}

const SEARCH_KINDS = [
	['processorResults', 'PROCESSOR'],
	['processGroupResults', 'PROCESS_GROUP'],
	['inputPortResults', 'INPUT_PORT'],
	['outputPortResults', 'OUTPUT_PORT'],
	['controllerServiceNodeResults', 'CONTROLLER_SERVICE'],
	['connectionResults', 'CONNECTION'],
	['remoteProcessGroupResults', 'REMOTE_GROUP'],
	['funnelResults', 'FUNNEL'],
	['labelResults', 'LABEL'],
	['parameterResults', 'PARAMETER'],
] as const;

interface SearchResultDto {
	readonly id?: string;
	readonly name?: string;
	readonly groupId?: string;
	readonly parentGroup?: { readonly id?: string; readonly name?: string };
	readonly matches?: readonly string[];
}

/** NiFi's own search. It matches names, ids, types, comments and property values. */
export async function searchFlow(client: NiFiClient, text: string, options?: ReadOptions): Promise<SearchHit[]> {
	const { searchResultsDTO = {} } = await client.get<{ searchResultsDTO?: Record<string, SearchResultDto[] | undefined> }>(
		'/flow/search-results',
		{ ...options, query: { q: text } }
	);
	return SEARCH_KINDS.flatMap(([key, kind]) => (searchResultsDTO[key] ?? []).map(hit => ({
		kind,
		id: hit.id ?? '',
		name: hit.name ?? '',
		groupId: hit.parentGroup?.id ?? hit.groupId ?? null,
		groupName: hit.parentGroup?.name ?? null,
		matches: hit.matches ?? [],
	})));
}
