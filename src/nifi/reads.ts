import { SMALL_ANSWER_BYTES, type NiFiClient, type RequestOptions } from './client.js';
import type { BulletinEntityDto, GroupFlowResponse, StatusHistoryResponse } from './dto.js';
import { NiFiError, notNiFi } from './errors.js';
import { mapLimit } from './limiter.js';
import type { Bulletin, ClusterInfo, FlowStatus, GroupFlow, NiFiInfo, SearchHit, StatusHistory } from './model.js';
import { toBulletins, toGroupFlow, toStatusHistory } from './normalize.js';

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
export async function getGroupFlow(client: NiFiClient, groupId: string, options?: ReadOptions): Promise<GroupFlow> {
	return toGroupFlow(await client.get<GroupFlowResponse>(`/flow/process-groups/${encodeURIComponent(groupId)}`, options));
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

const MAX_BULLETINS = 1000;
const MAX_PARALLEL_READS = 6;

/** Messages of a group and of everything inside it. NiFi's own filter only knows the group right around a component. */
export async function getBulletinsWithin(client: NiFiClient, groupId: string, limit: number): Promise<Bulletin[]> {
	const all = await getBulletins(client, { limit: MAX_BULLETINS });
	const places = [...new Set(all.flatMap(bulletin => bulletin.groupId ?? []))];
	const isInside = await mapLimit(places, MAX_PARALLEL_READS, async place =>
		place === groupId || (await getGroupFlow(client, place).catch(() => null))?.path.some(crumb => crumb.id === groupId) === true);
	const inside = new Set(places.filter((_, i) => isInside[i]));
	return all.filter(bulletin => bulletin.groupId !== null && inside.has(bulletin.groupId)).slice(-limit);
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

export interface ControllerService {
	readonly id: string;
	readonly name: string;
	readonly type: string;
	readonly groupId: string | null;
	readonly state: string;
	readonly validationErrors: readonly string[];
	readonly usedBy: ReadonlyArray<{ readonly id: string; readonly name: string; readonly state: string }>;
}

interface ControllerServiceDto {
	readonly id?: string;
	readonly parentGroupId?: string;
	readonly component?: {
		readonly name?: string; readonly type?: string; readonly state?: string; readonly parentGroupId?: string;
		readonly validationErrors?: readonly string[];
		readonly referencingComponents?: ReadonlyArray<{ readonly id?: string; readonly component?: { readonly name?: string; readonly state?: string } }>;
	};
}

export async function getControllerServices(
	client: NiFiClient,
	groupId: string,
	scope: { readonly includeAncestors: boolean; readonly includeDescendants: boolean },
	options?: ReadOptions
): Promise<ControllerService[]> {
	const { controllerServices = [] } = await client.get<{ controllerServices?: ControllerServiceDto[] }>(
		`/flow/process-groups/${encodeURIComponent(groupId)}/controller-services`,
		{ ...options, query: { includeAncestorGroups: scope.includeAncestors, includeDescendantGroups: scope.includeDescendants } }
	);
	return controllerServices.map(toControllerService);
}

function toControllerService(entity: ControllerServiceDto): ControllerService {
	const { component } = entity;
	return {
		id: entity.id ?? '',
		name: component?.name ?? 'No permission to view',
		type: component?.type?.split('.').at(-1) ?? 'Unknown',
		groupId: component?.parentGroupId ?? entity.parentGroupId ?? null,
		state: component?.state ?? 'UNKNOWN',
		validationErrors: component?.validationErrors ?? [],
		usedBy: (component?.referencingComponents ?? []).map(r => ({
			id: r.id ?? '',
			name: r.component?.name ?? 'No permission to view',
			state: r.component?.state ?? 'UNKNOWN',
		})),
	};
}
