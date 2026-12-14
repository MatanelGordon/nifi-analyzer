/** Ready-made values of the app's own model, for tests that need no NiFi at all. */
import type { Connection, Endpoint, GroupFlow, Port, ProcessGroup, Processor, StatusPoint, Throughput } from '../../src/nifi/model.js';
import type { ProvenanceEvent } from '../../src/nifi/provenance.js';

export const IDLE: Throughput = { inCount: 0, inBytes: 0, outCount: 0, outBytes: 0, readBytes: 0, writtenBytes: 0, taskCount: 0, taskNanos: 0, activeThreads: 0 };

export function aProcessor(change: Partial<Processor> & { readonly id: string }): Processor {
	return {
		kind: 'PROCESSOR', readable: true, name: change.id, position: { x: 0, y: 0 }, groupId: 'root-id', type: 'UpdateAttribute', status: 'Running',
		validationErrors: [], runDurationMs: 0, concurrentTasks: 1, schedulingStrategy: 'TIMER_DRIVEN', runSchedule: '0 sec', execution: 'ALL_NODES',
		penaltyDuration: '30 sec', yieldDuration: '1 sec', comments: '', properties: {}, relationships: [], throughput: IDLE, bulletins: [],
		...change,
	};
}

export function aPort(change: Partial<Port> & { readonly id: string }): Port {
	return { kind: 'INPUT_PORT', readable: true, name: change.id, position: { x: 0, y: 0 }, groupId: 'root-id', status: 'Running', validationErrors: [], throughput: IDLE, ...change };
}

export function aGroup(change: Partial<ProcessGroup> & { readonly id: string }): ProcessGroup {
	return {
		kind: 'PROCESS_GROUP', readable: true, name: change.id, position: { x: 0, y: 0 }, parentId: 'root-id', comments: '', running: 0, stopped: 0, invalid: 0,
		disabled: 0, inputPorts: 0, outputPorts: 0, queuedCount: 0, queuedBytes: 0, throughput: IDLE, version: null, bulletins: [],
		...change,
	};
}

/** `'a'` stands for the processor with that id. */
export const anEnd = (end: string | Partial<Endpoint>): Endpoint => {
	const given = typeof end === 'string' ? { id: end } : end;
	const id = given.id ?? 'end';
	return { groupId: 'root-id', name: id, type: 'PROCESSOR', ...given, id };
};

export function aConnection(from: string | Partial<Endpoint>, to: string | Partial<Endpoint>, change: Partial<Connection> = {}): Connection {
	const [source, destination] = [anEnd(from), anEnd(to)];
	return {
		id: `${source.id}->${destination.id}`, readable: true, groupId: 'root-id', name: 'success', source, destination, relationships: ['success'], bends: [],
		backPressureCount: 10_000, backPressureSize: '1 GB', expiration: '0 sec', loadBalance: null, queuedCount: 0, queuedBytes: 0,
		percentUsed: 0, percentUsedCount: 0, percentUsedBytes: 0,
		...change,
	};
}

export function aFlow(change: Partial<GroupFlow> = {}): GroupFlow {
	const id = change.id ?? 'root-id';
	const name = change.name ?? 'NiFi Flow';
	return {
		id, name, parentId: null, path: [{ id, name }], groups: [], processors: [], ports: [], funnels: [], remoteGroups: [], labels: [], connections: [],
		...change,
	};
}

export function aPoint(timestamp: number, change: Partial<StatusPoint> = {}): StatusPoint {
	return {
		timestamp, averageLineageMs: 0, bytesWritten: 0, outputCount: 0, bytesTransferred: 0, flowFilesRemoved: 0, bytesRead: 0, taskNanos: 0,
		averageTaskNanos: 0, outputBytes: 0, taskCount: 0, inputBytes: 0, taskMillis: 0, inputCount: 0,
		...change,
	};
}

export function anEvent(change: Partial<ProvenanceEvent> & { readonly eventId: number }): ProvenanceEvent {
	return {
		nodeId: null, nodeAddress: null, time: 1_700_000_000_000, type: 'CREATE', durationMs: 2, lineageMs: 40,
		flowFileUuid: `f10f0000-0000-4000-8000-${change.eventId.toString(16).padStart(12, '0')}`, sizeBytes: 1024, groupId: 'root-id', componentId: 'generate',
		componentName: 'Generate', contentEqual: false, relationship: null, details: null, attributes: [{ name: 'filename', value: 'a.txt' }], parentUuids: [], childUuids: [],
		...change,
	};
}
