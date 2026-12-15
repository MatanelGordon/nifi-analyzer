/** Turns NiFi's REST entities into the model the rest of the app uses. Pure functions only. */
import type {
	BreadcrumbDto, BulletinEntityDto, ComponentSnapshotDto, ConnectableDto, ConnectionEntityDto, GroupEntityDto, GroupFlowResponse, LabelEntityDto,
	PortEntityDto, PositionDto, ProcessorConfigDto, ProcessorEntityDto, PropertyDescriptorDto, RemoteGroupEntityDto, StatusHistoryResponse, StatusSnapshotDto,
} from './dto.js';
import type {
	Bulletin, ConnectableType, Connection, Crumb, Endpoint, GroupFlow, Label, Point, Port, ProcessGroup, Processor,
	RemoteGroup, RunStatus, StatusHistory, StatusPoint, Throughput,
} from './model.js';
import { isObject, listOr, numberOr, objectOr, objectsIn, textOr, textsIn } from './normalize-values.js';

export const SENSITIVE_PLACEHOLDER = 'SENSITIVE VALUE';
const HIDDEN_NAME = 'No permission to view';
const RUN_STATUSES: ReadonlySet<string> = new Set<RunStatus>(['Running', 'Stopped', 'Invalid', 'Disabled', 'Validating']);
const DEFAULT_LABEL_PX = 150;

/** Told about a component that cannot be used at all, in words for the report. */
export type OnLeftOut = (problem: { readonly componentId: string | null; readonly componentName: string | null; readonly message: string }) => void;

export function toGroupFlow(response: GroupFlowResponse, onLeftOut?: OnLeftOut): GroupFlow {
	const group = objectOr(objectOr(response)?.processGroupFlow);
	const id = textOr(group?.id, '');
	const flow = objectOr(group?.flow);
	const path = toPath(group?.breadcrumb);
	const all = <D extends object, T>(entities: readonly D[] | undefined, kind: string, convert: (entity: D) => T & { readonly id: string }): T[] =>
		distinct(objectsIn(entities).map(convert), kind, onLeftOut);
	return {
		id,
		name: path.at(-1)?.name ?? id,
		parentId: textOr(group?.parentGroupId, null),
		path,
		groups: all(flow?.processGroups, 'process group', entity => toProcessGroup(entity, id)),
		processors: all(flow?.processors, 'processor', entity => toProcessor(entity, id)),
		ports: [
			...all(flow?.inputPorts, 'input port', entity => toPort(entity, 'INPUT_PORT', id)),
			...all(flow?.outputPorts, 'output port', entity => toPort(entity, 'OUTPUT_PORT', id)),
		],
		funnels: all(flow?.funnels, 'funnel', entity => ({ id: textOr(entity.id, ''), position: toPoint(entity.position) })),
		remoteGroups: all(flow?.remoteProcessGroups, 'remote process group', toRemoteGroup),
		labels: objectsIn(flow?.labels).flatMap(toLabel),
		// A line without both ends cannot be drawn or counted.
		connections: all(flow?.connections, 'connection', entity => toConnection(entity, id)).filter(connection => connection.source.id && connection.destination.id),
	};
}

/** Without an id nothing can refer to a component, and the same id twice would count it twice. */
function distinct<T>(components: ReadonlyArray<T & { readonly id: string; readonly name?: string }>, kind: string, onLeftOut: OnLeftOut | undefined): T[] {
	const seen = new Set<string>();
	return components.filter(({ id, name = null }) => {
		const isUsable = id !== '' && !seen.has(id);
		if (!isUsable) onLeftOut?.({ componentId: id || null, componentName: name, message: id ? `NiFi listed this ${kind} twice. It is counted once.` : `NiFi sent a ${kind} without an id, so it is left out.` });
		seen.add(id);
		return isUsable;
	});
}

export function toProcessor(entity: ProcessorEntityDto, groupId: string): Processor {
	const component = objectOr(entity.component);
	const status = objectOr(entity.status);
	const config = objectOr(component?.config) ?? {};
	const snapshot = objectOr(status?.aggregateSnapshot);
	const fullType = textOr(component?.type, textOr(snapshot?.type, 'Unknown'));
	return {
		kind: 'PROCESSOR',
		id: textOr(entity.id, textOr(component?.id, '')),
		readable: component !== undefined,
		name: textOr(component?.name, HIDDEN_NAME),
		position: toPoint(entity.position),
		groupId: textOr(component?.parentGroupId, textOr(status?.groupId, groupId)),
		type: fullType.split('.').at(-1) ?? fullType,
		status: processorStatus(entity),
		validationErrors: textsIn(component?.validationErrors),
		runDurationMs: numberOr(config.runDurationMillis, 0),
		concurrentTasks: numberOr(config.concurrentlySchedulableTaskCount, 1),
		schedulingStrategy: textOr(config.schedulingStrategy, 'TIMER_DRIVEN'),
		runSchedule: textOr(config.schedulingPeriod, '0 sec'),
		execution: config.executionNode === 'PRIMARY' ? 'PRIMARY_NODE' : 'ALL_NODES',
		penaltyDuration: textOr(config.penaltyDuration, ''),
		yieldDuration: textOr(config.yieldDuration, ''),
		comments: textOr(config.comments, ''),
		properties: toProperties(config),
		relationships: objectsIn(component?.relationships).map(r => ({
			name: textOr(r.name, ''),
			description: textOr(r.description, ''),
			autoTerminated: r.autoTerminate === true,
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
	const properties = objectOr(config.properties) ?? {};
	const descriptors = objectOr(config.descriptors) ?? {};
	const sensitiveDynamic = new Set(textsIn(config.sensitiveDynamicPropertyNames));
	const names = new Set([...Object.keys(descriptors), ...Object.keys(properties)]);

	return Object.fromEntries([...names].map(name => {
		const descriptor = unwrapDescriptor(descriptors[name]);
		const current = properties[name];
		if (descriptor?.sensitive || sensitiveDynamic.has(name)) return [name, current == null ? null : SENSITIVE_PLACEHOLDER];
		// An empty text was set on purpose and replaces the default. Only null means “not set”.
		return [name, textOr(current, textOr(descriptor?.defaultValue, null))];
	}));
}

function unwrapDescriptor(raw: PropertyDescriptorDto | { readonly propertyDescriptor?: PropertyDescriptorDto } | undefined): PropertyDescriptorDto | undefined {
	if (!isObject(raw)) return undefined;
	return 'propertyDescriptor' in raw ? objectOr(raw.propertyDescriptor) : raw as PropertyDescriptorDto;
}

export function toPort(entity: PortEntityDto, kind: Port['kind'], groupId: string): Port {
	const component = objectOr(entity.component);
	const snapshot = objectOr(entity.status?.aggregateSnapshot);
	const reported = entity.status?.runStatus ?? snapshot?.runStatus;
	const errors = textsIn(component?.validationErrors);
	const status = reported && RUN_STATUSES.has(reported) ? reported as RunStatus : fromState(component?.state);
	return {
		kind,
		id: textOr(entity.id, ''),
		readable: component !== undefined,
		name: textOr(component?.name, HIDDEN_NAME),
		position: toPoint(entity.position),
		groupId: textOr(component?.parentGroupId, groupId),
		status: status === 'Stopped' && errors.length > 0 ? 'Invalid' : status,
		validationErrors: errors,
		throughput: toThroughput(snapshot),
	};
}

export function toProcessGroup(entity: GroupEntityDto, parentId: string | null): ProcessGroup {
	const component = objectOr(entity.component);
	const snapshot = objectOr(entity.status?.aggregateSnapshot);
	const version = objectOr(component?.versionControlInformation);
	return {
		kind: 'PROCESS_GROUP',
		id: textOr(entity.id, ''),
		readable: component !== undefined,
		name: textOr(component?.name, HIDDEN_NAME),
		position: toPoint(entity.position),
		parentId: textOr(component?.parentGroupId, parentId),
		comments: textOr(component?.comments, ''),
		running: numberOr(entity.runningCount, 0),
		stopped: numberOr(entity.stoppedCount, 0),
		invalid: numberOr(entity.invalidCount, 0),
		disabled: numberOr(entity.disabledCount, 0),
		inputPorts: numberOr(entity.inputPortCount, 0),
		outputPorts: numberOr(entity.outputPortCount, 0),
		queuedCount: numberOr(snapshot?.flowFilesQueued, 0),
		queuedBytes: numberOr(snapshot?.bytesQueued, 0),
		throughput: toThroughput(snapshot),
		version: version
			? { flowName: textOr(version.flowName, ''), version: textOr(version.version, ''), state: textOr(version.state, textOr(entity.versionedFlowState, '')) }
			: null,
		bulletins: toBulletins(entity.bulletins),
	};
}

export function toConnection(entity: ConnectionEntityDto, groupId: string): Connection {
	const component = objectOr(entity.component);
	const snapshot = objectOr(entity.status?.aggregateSnapshot);
	const relationships = textsIn(component?.selectedRelationships);
	const source = toEndpoint(component?.source, entity.sourceId, entity.sourceGroupId, entity.sourceType, groupId, component ? snapshot?.sourceName : undefined);
	const destination = toEndpoint(component?.destination, entity.destinationId, entity.destinationGroupId, entity.destinationType, groupId, component ? snapshot?.destinationName : undefined);
	const percentUsedCount = numberOr(snapshot?.percentUseCount, 0);
	const percentUsedBytes = numberOr(snapshot?.percentUseBytes, 0);
	const strategy = textOr(component?.loadBalanceStrategy, null);
	const expiration = textOr(component?.flowFileExpiration, null);
	return {
		id: textOr(entity.id, ''),
		readable: component !== undefined,
		groupId: textOr(component?.parentGroupId, groupId),
		// NiFi leaves the name empty and shows the relationships instead.
		name: textOr(component?.name, '').trim() || relationships.join(', '),
		source,
		destination,
		relationships,
		bends: listOr(entity.bends).map(toPoint),
		backPressureCount: numberOr(component?.backPressureObjectThreshold, null),
		backPressureSize: textOr(component?.backPressureDataSizeThreshold, null),
		// NiFi writes “never” as no time at all.
		expiration: expiration && /^\s*0+\s/.test(expiration) ? null : expiration,
		loadBalance: strategy && strategy !== 'DO_NOT_LOAD_BALANCE'
			? {
				strategy,
				partitionAttribute: textOr(component?.loadBalancePartitionAttribute, null) || null,
				compression: textOr(component?.loadBalanceCompression, null),
				status: textOr(component?.loadBalanceStatus, null),
			}
			: null,
		queuedCount: numberOr(snapshot?.flowFilesQueued, 0),
		queuedBytes: numberOr(snapshot?.bytesQueued, 0),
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
	const kind = textOr(dto?.type, textOr(type, 'PROCESSOR')) as ConnectableType;
	return {
		id: textOr(dto?.id, textOr(id, '')),
		groupId: textOr(dto?.groupId, textOr(groupId, fallbackGroupId)),
		name: textOr(dto?.name, '') || textOr(statusName, '') || (kind === 'FUNNEL' ? 'Funnel' : HIDDEN_NAME),
		type: kind,
	};
}

function toRemoteGroup(entity: RemoteGroupEntityDto): RemoteGroup {
	const component = objectOr(entity.component);
	return {
		id: textOr(entity.id, ''),
		readable: component !== undefined,
		name: textOr(component?.name, HIDDEN_NAME),
		position: toPoint(entity.position),
		targetUri: textOr(component?.targetUri, ''),
		transmitting: component?.transmitting === true,
	};
}

function toLabel(entity: LabelEntityDto): Label[] {
	const component = objectOr(entity.component);
	const id = textOr(entity.id, '');
	if (!component || !id) return [];
	return [{
		id,
		...toPoint(entity.position),
		text: textOr(component.label, ''),
		width: numberOr(entity.dimensions?.width, numberOr(component.width, DEFAULT_LABEL_PX)),
		height: numberOr(entity.dimensions?.height, numberOr(component.height, DEFAULT_LABEL_PX)),
		color: textOr(component.style?.['background-color'], null),
	}];
}

export function toBulletins(entities: readonly BulletinEntityDto[] | undefined): Bulletin[] {
	return objectsIn(entities).flatMap(entity => {
		const bulletin = objectOr(entity.bulletin);
		const message = textOr(bulletin?.message, '');
		if (!bulletin || !message) return [];
		return [{
			level: textOr(bulletin.level, 'INFO'),
			message,
			sourceId: textOr(bulletin.sourceId, textOr(entity.sourceId, null)),
			sourceName: textOr(bulletin.sourceName, null),
			groupId: textOr(bulletin.groupId, textOr(entity.groupId, null)),
			nodeAddress: textOr(entity.nodeAddress, null),
			time: textOr(bulletin.timestamp, textOr(entity.timestamp, '')),
		}];
	});
}

export function toStatusHistory(response: StatusHistoryResponse): StatusHistory {
	const history = objectOr(objectOr(response)?.statusHistory);
	return {
		total: toStatusPoints(history?.aggregateSnapshots),
		nodes: objectsIn(history?.nodeSnapshots).flatMap(node => {
			const id = textOr(node.nodeId, '');
			return id ? [{ id, address: textOr(node.address, 'unknown'), apiPort: numberOr(node.apiPort, 0), points: toStatusPoints(node.statusSnapshots) }] : [];
		}),
	};
}

function toStatusPoints(snapshots: readonly StatusSnapshotDto[] | undefined): StatusPoint[] {
	return objectsIn(snapshots).flatMap(snapshot => {
		const timestamp = numberOr(snapshot.timestamp, null);
		const m = objectOr(snapshot.statusMetrics);
		return timestamp === null ? [] : [{
			timestamp,
			averageLineageMs: numberOr(m?.averageLineageDuration, 0),
			bytesWritten: numberOr(m?.bytesWritten, 0),
			outputCount: numberOr(m?.outputCount, 0),
			bytesTransferred: numberOr(m?.bytesTransferred, 0),
			flowFilesRemoved: numberOr(m?.flowFilesRemoved, 0),
			bytesRead: numberOr(m?.bytesRead, 0),
			taskNanos: numberOr(m?.taskNanos, 0),
			averageTaskNanos: numberOr(m?.averageTaskNanos, 0),
			outputBytes: numberOr(m?.outputBytes, 0),
			taskCount: numberOr(m?.taskCount, 0),
			inputBytes: numberOr(m?.inputBytes, 0),
			taskMillis: numberOr(m?.taskMillis, 0),
			inputCount: numberOr(m?.inputCount, 0),
		}];
	});
}

function toThroughput(snapshot: ComponentSnapshotDto | undefined): Throughput {
	return {
		inCount: numberOr(snapshot?.flowFilesIn, 0),
		inBytes: numberOr(snapshot?.bytesIn, 0),
		outCount: numberOr(snapshot?.flowFilesOut, 0),
		outBytes: numberOr(snapshot?.bytesOut, 0),
		readBytes: numberOr(snapshot?.bytesRead, 0),
		writtenBytes: numberOr(snapshot?.bytesWritten, 0),
		taskCount: numberOr(snapshot?.taskCount, 0),
		taskNanos: numberOr(snapshot?.tasksDurationNanos, 0),
		activeThreads: numberOr(snapshot?.activeThreadCount, 0),
	};
}

function toPath(breadcrumb: BreadcrumbDto | undefined): Crumb[] {
	if (!isObject(breadcrumb)) return [];
	const id = textOr(breadcrumb.id, textOr(breadcrumb.breadcrumb?.id, ''));
	return [...toPath(breadcrumb.parentBreadcrumb), { id, name: textOr(breadcrumb.breadcrumb?.name, HIDDEN_NAME) }];
}

function toPoint(position: PositionDto | undefined): Point {
	return { x: numberOr(position?.x, 0), y: numberOr(position?.y, 0) };
}
