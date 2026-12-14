import type {
	BreadcrumbDto, BulletinEntityDto, ComponentSnapshotDto, ConnectableDto, ConnectionEntityDto, GroupEntityDto,
	GroupFlowResponse, LabelEntityDto, PortEntityDto, PositionDto, ProcessorConfigDto, ProcessorEntityDto,
	PropertyDescriptorDto, RemoteGroupEntityDto, StatusHistoryResponse, StatusSnapshotDto,
} from './dto.js';
import type {
	Bulletin, ConnectableType, Connection, Crumb, Endpoint, GroupFlow, Label, Point, Port, ProcessGroup, Processor,
	RemoteGroup, RunStatus, StatusHistory, StatusPoint, Throughput,
} from './model.js';

export const SENSITIVE_PLACEHOLDER = 'SENSITIVE VALUE';
const HIDDEN_NAME = 'No permission to view';
const RUN_STATUSES: ReadonlySet<string> = new Set<RunStatus>(['Running', 'Stopped', 'Invalid', 'Disabled', 'Validating']);

export function toGroupFlow(response: GroupFlowResponse): GroupFlow {
	const group = response.processGroupFlow;
	const id = group?.id ?? '';
	const flow = group?.flow ?? {};
	const path = toPath(group?.breadcrumb);
	return {
		id,
		name: path.at(-1)?.name ?? id,
		parentId: group?.parentGroupId ?? null,
		path,
		groups: (flow.processGroups ?? []).map(entity => toProcessGroup(entity, id)),
		processors: (flow.processors ?? []).map(entity => toProcessor(entity, id)),
		ports: [
			...(flow.inputPorts ?? []).map(entity => toPort(entity, 'INPUT_PORT', id)),
			...(flow.outputPorts ?? []).map(entity => toPort(entity, 'OUTPUT_PORT', id)),
		],
		funnels: (flow.funnels ?? []).map(entity => ({ id: entity.id ?? '', position: toPoint(entity.position) })),
		remoteGroups: (flow.remoteProcessGroups ?? []).map(toRemoteGroup),
		labels: (flow.labels ?? []).flatMap(toLabel),
		connections: (flow.connections ?? []).map(entity => toConnection(entity, id)),
	};
}

export function toProcessor(entity: ProcessorEntityDto, groupId: string): Processor {
	const { component, status } = entity;
	const config = component?.config ?? {};
	const snapshot = status?.aggregateSnapshot;
	const fullType = component?.type ?? snapshot?.type ?? 'Unknown';
	return {
		kind: 'PROCESSOR',
		id: entity.id ?? component?.id ?? '',
		readable: component !== undefined,
		name: component?.name ?? HIDDEN_NAME,
		position: toPoint(entity.position),
		groupId: component?.parentGroupId ?? status?.groupId ?? groupId,
		type: fullType.split('.').at(-1) ?? fullType,
		status: processorStatus(entity),
		validationErrors: component?.validationErrors ?? [],
		runDurationMs: config.runDurationMillis ?? 0,
		concurrentTasks: config.concurrentlySchedulableTaskCount ?? 1,
		schedulingStrategy: config.schedulingStrategy ?? 'TIMER_DRIVEN',
		runSchedule: config.schedulingPeriod ?? '0 sec',
		execution: config.executionNode === 'PRIMARY' ? 'PRIMARY_NODE' : 'ALL_NODES',
		penaltyDuration: config.penaltyDuration ?? '',
		yieldDuration: config.yieldDuration ?? '',
		comments: config.comments ?? '',
		properties: toProperties(config),
		relationships: (component?.relationships ?? []).map(r => ({
			name: r.name ?? '',
			description: r.description ?? '',
			autoTerminated: r.autoTerminate ?? false,
		})),
		throughput: toThroughput(snapshot),
		bulletins: toBulletins(entity.bulletins),
	};
}

function processorStatus(entity: ProcessorEntityDto): RunStatus {
	const reported = entity.status?.runStatus ?? entity.status?.aggregateSnapshot?.runStatus;
	if (reported && RUN_STATUSES.has(reported)) return reported as RunStatus;
	if (entity.component?.validationStatus === 'INVALID') return 'Invalid';
	return fromState(entity.component?.state);
}

function fromState(state: string | undefined): RunStatus {
	switch (state) {
		case 'RUNNING': return 'Running';
		case 'STOPPED': return 'Stopped';
		case 'DISABLED': return 'Disabled';
		default: return 'Unknown';
	}
}

/** Configured values, with the descriptor's default where nothing is set. Secrets never leave here. */
export function toProperties(config: ProcessorConfigDto): Record<string, string | null> {
	const properties = config.properties ?? {};
	const descriptors = config.descriptors ?? {};
	const sensitiveDynamic = new Set(config.sensitiveDynamicPropertyNames ?? []);
	const names = new Set([...Object.keys(descriptors), ...Object.keys(properties)]);

	return Object.fromEntries([...names].map(name => {
		const descriptor = unwrapDescriptor(descriptors[name]);
		const current = properties[name];
		if (descriptor?.sensitive || sensitiveDynamic.has(name)) return [name, current == null ? null : SENSITIVE_PLACEHOLDER];
		// An empty text was set on purpose and replaces the default. Only null means “not set”.
		return [name, current ?? descriptor?.defaultValue ?? null];
	}));
}

function unwrapDescriptor(raw: PropertyDescriptorDto | { readonly propertyDescriptor?: PropertyDescriptorDto } | undefined): PropertyDescriptorDto | undefined {
	if (!raw) return undefined;
	return 'propertyDescriptor' in raw ? raw.propertyDescriptor : raw as PropertyDescriptorDto;
}

export function toPort(entity: PortEntityDto, kind: Port['kind'], groupId: string): Port {
	const reported = entity.status?.runStatus ?? entity.status?.aggregateSnapshot?.runStatus;
	const errors = entity.component?.validationErrors ?? [];
	const status = reported && RUN_STATUSES.has(reported) ? reported as RunStatus : fromState(entity.component?.state);
	return {
		kind,
		id: entity.id ?? '',
		readable: entity.component !== undefined,
		name: entity.component?.name ?? HIDDEN_NAME,
		position: toPoint(entity.position),
		groupId: entity.component?.parentGroupId ?? groupId,
		status: status === 'Stopped' && errors.length > 0 ? 'Invalid' : status,
		validationErrors: errors,
		throughput: toThroughput(entity.status?.aggregateSnapshot),
	};
}

export function toProcessGroup(entity: GroupEntityDto, parentId: string | null): ProcessGroup {
	const { component } = entity;
	const snapshot = entity.status?.aggregateSnapshot;
	const version = component?.versionControlInformation;
	return {
		kind: 'PROCESS_GROUP',
		id: entity.id ?? '',
		readable: component !== undefined,
		name: component?.name ?? HIDDEN_NAME,
		position: toPoint(entity.position),
		parentId: component?.parentGroupId ?? parentId,
		comments: component?.comments ?? '',
		running: entity.runningCount ?? 0,
		stopped: entity.stoppedCount ?? 0,
		invalid: entity.invalidCount ?? 0,
		disabled: entity.disabledCount ?? 0,
		inputPorts: entity.inputPortCount ?? 0,
		outputPorts: entity.outputPortCount ?? 0,
		queuedCount: snapshot?.flowFilesQueued ?? 0,
		queuedBytes: snapshot?.bytesQueued ?? 0,
		throughput: toThroughput(snapshot),
		version: version
			? { flowName: version.flowName ?? '', version: String(version.version ?? ''), state: version.state ?? entity.versionedFlowState ?? '' }
			: null,
		bulletins: toBulletins(entity.bulletins),
	};
}

export function toConnection(entity: ConnectionEntityDto, groupId: string): Connection {
	const { component } = entity;
	const snapshot = entity.status?.aggregateSnapshot;
	const relationships = component?.selectedRelationships ?? [];
	const source = toEndpoint(component?.source, entity.sourceId, entity.sourceGroupId, entity.sourceType, groupId, component ? snapshot?.sourceName : undefined);
	const destination = toEndpoint(component?.destination, entity.destinationId, entity.destinationGroupId, entity.destinationType, groupId, component ? snapshot?.destinationName : undefined);
	const percentUsedCount = snapshot?.percentUseCount ?? 0;
	const percentUsedBytes = snapshot?.percentUseBytes ?? 0;
	const strategy = component?.loadBalanceStrategy;
	return {
		id: entity.id ?? '',
		readable: component !== undefined,
		groupId: component?.parentGroupId ?? groupId,
		// NiFi leaves the name empty and shows the relationships instead.
		name: component?.name?.trim() || relationships.join(', '),
		source,
		destination,
		relationships,
		bends: (entity.bends ?? []).map(toPoint),
		backPressureCount: component?.backPressureObjectThreshold ?? null,
		backPressureSize: component?.backPressureDataSizeThreshold ?? null,
		// NiFi writes “never” as no time at all.
		expiration: /^\s*0+\s/.test(component?.flowFileExpiration ?? '0 sec') ? null : component?.flowFileExpiration ?? null,
		loadBalance: strategy && strategy !== 'DO_NOT_LOAD_BALANCE'
			? {
				strategy,
				partitionAttribute: component.loadBalancePartitionAttribute || null,
				compression: component.loadBalanceCompression ?? null,
				status: component.loadBalanceStatus ?? null,
			}
			: null,
		queuedCount: snapshot?.flowFilesQueued ?? 0,
		queuedBytes: snapshot?.bytesQueued ?? 0,
		percentUsed: Math.max(percentUsedCount, percentUsedBytes),
		percentUsedCount,
		percentUsedBytes,
	};
}

function toEndpoint(
	dto: ConnectableDto | undefined,
	id: string | undefined,
	groupId: string | undefined,
	type: string | undefined,
	fallbackGroupId: string,
	statusName: string | undefined
): Endpoint {
	const kind = (dto?.type ?? type ?? 'PROCESSOR') as ConnectableType;
	return {
		id: dto?.id ?? id ?? '',
		groupId: dto?.groupId ?? groupId ?? fallbackGroupId,
		name: dto?.name || statusName || (kind === 'FUNNEL' ? 'Funnel' : HIDDEN_NAME),
		type: kind,
	};
}

function toRemoteGroup(entity: RemoteGroupEntityDto): RemoteGroup {
	return {
		id: entity.id ?? '',
		readable: entity.component !== undefined,
		name: entity.component?.name ?? HIDDEN_NAME,
		position: toPoint(entity.position),
		targetUri: entity.component?.targetUri ?? '',
		transmitting: entity.component?.transmitting ?? false,
	};
}

function toLabel(entity: LabelEntityDto): Label[] {
	if (!entity.component) return [];
	return [{
		id: entity.id ?? '',
		...toPoint(entity.position),
		text: entity.component.label ?? '',
		width: entity.dimensions?.width ?? entity.component.width ?? 150,
		height: entity.dimensions?.height ?? entity.component.height ?? 150,
		color: entity.component.style?.['background-color'] ?? null,
	}];
}

export function toBulletins(entities: readonly BulletinEntityDto[] | undefined): Bulletin[] {
	return (entities ?? []).flatMap(entity => {
		const { bulletin } = entity;
		if (!bulletin?.message) return [];
		return [{
			level: bulletin.level ?? 'INFO',
			message: bulletin.message,
			sourceId: bulletin.sourceId ?? entity.sourceId ?? null,
			sourceName: bulletin.sourceName ?? null,
			groupId: bulletin.groupId ?? entity.groupId ?? null,
			nodeAddress: entity.nodeAddress ?? null,
			time: bulletin.timestamp ?? entity.timestamp ?? '',
		}];
	});
}

export function toStatusHistory(response: StatusHistoryResponse): StatusHistory {
	const history = response.statusHistory;
	return {
		total: toStatusPoints(history?.aggregateSnapshots),
		nodes: (history?.nodeSnapshots ?? []).flatMap(node => node.nodeId
			? [{ id: node.nodeId, address: node.address ?? 'unknown', apiPort: node.apiPort ?? 0, points: toStatusPoints(node.statusSnapshots) }]
			: []),
	};
}

function toStatusPoints(snapshots: readonly StatusSnapshotDto[] | undefined): StatusPoint[] {
	return (snapshots ?? []).flatMap(({ timestamp, statusMetrics: m = {} }) => timestamp === undefined ? [] : [{
		timestamp,
		averageLineageMs: m.averageLineageDuration ?? 0,
		bytesWritten: m.bytesWritten ?? 0,
		outputCount: m.outputCount ?? 0,
		bytesTransferred: m.bytesTransferred ?? 0,
		flowFilesRemoved: m.flowFilesRemoved ?? 0,
		bytesRead: m.bytesRead ?? 0,
		taskNanos: m.taskNanos ?? 0,
		averageTaskNanos: m.averageTaskNanos ?? 0,
		outputBytes: m.outputBytes ?? 0,
		taskCount: m.taskCount ?? 0,
		inputBytes: m.inputBytes ?? 0,
		taskMillis: m.taskMillis ?? 0,
		inputCount: m.inputCount ?? 0,
	}]);
}

function toThroughput(snapshot: ComponentSnapshotDto | undefined): Throughput {
	return {
		inCount: snapshot?.flowFilesIn ?? 0,
		inBytes: snapshot?.bytesIn ?? 0,
		outCount: snapshot?.flowFilesOut ?? 0,
		outBytes: snapshot?.bytesOut ?? 0,
		readBytes: snapshot?.bytesRead ?? 0,
		writtenBytes: snapshot?.bytesWritten ?? 0,
		taskCount: snapshot?.taskCount ?? 0,
		taskNanos: snapshot?.tasksDurationNanos ?? 0,
		activeThreads: snapshot?.activeThreadCount ?? 0,
	};
}

function toPath(breadcrumb: BreadcrumbDto | undefined): Crumb[] {
	if (!breadcrumb) return [];
	const id = breadcrumb.id ?? breadcrumb.breadcrumb?.id ?? '';
	return [...toPath(breadcrumb.parentBreadcrumb), { id, name: breadcrumb.breadcrumb?.name ?? HIDDEN_NAME }];
}

function toPoint(position: PositionDto | undefined): Point {
	return { x: position?.x ?? 0, y: position?.y ?? 0 };
}
