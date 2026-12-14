import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { Bulletin, Connection, Endpoint, GroupFlow, Processor, StatusHistory, StatusPoint } from '../nifi/model.js';
import type { ProvenanceEvent } from '../nifi/provenance.js';
import { INDEXES, TABLES, UNIQUE_EVENTS } from './schema.js';

/** Stands for the whole cluster in `processors_status_history`. */
export const TOTAL_NODE_ID = 'TOTAL';
/** How NiFi writes that FlowFiles are kept for ever. */
const NEVER_EXPIRES = '0 sec';

export interface Issue {
	readonly step: 'groups' | 'metrics' | 'bulletins' | 'provenance';
	readonly componentId: string | null;
	readonly componentName: string | null;
	readonly message: string;
}

export interface AnalysisStore {
	saveInfo(info: Readonly<Record<string, string | number | null>>): void;
	saveGroup(flow: GroupFlow): void;
	saveHistory(processorId: string, history: StatusHistory): void;
	saveBulletins(bulletins: readonly Bulletin[]): void;
	/** Returns how many of the events were new. */
	saveProvenance(events: readonly ProvenanceEvent[]): number;
	saveIssue(issue: Issue): void;
	/** Builds the indexes and closes the file. */
	finish(): void;
	/** Closes without finishing, for a run that failed or was cancelled. */
	abandon(): void;
}

/** Creates a new database, replacing a file that is already there. */
export function createStore(filePath: string): AnalysisStore {
	for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(`${filePath}${suffix}`, { force: true });
	const db = new Database(filePath);
	// A crash loses the run anyway, so durability is traded for speed while writing.
	db.pragma('journal_mode = MEMORY');
	db.pragma('synchronous = OFF');
	db.pragma('foreign_keys = ON');
	db.exec(TABLES + UNIQUE_EVENTS);

	const insert = (table: string, columns: readonly string[], mode = 'INSERT OR REPLACE') =>
		db.prepare(`${mode} INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);

	const statements = {
		info: insert('analysis_info', ['key', 'value']),
		group: insert('process_groups', ['id', 'name', 'parent_id', 'path', 'depth', 'comments', 'version_flow_name', 'version', 'version_state'], 'INSERT OR IGNORE'),
		processor: insert('processors_info', [
			'id', 'name', 'type', 'run_duration', 'concurrent_tasks', 'scheduling_strategy', 'run_schedule', 'execution',
			'comments', 'pg_id', 'run_status', 'validation_errors', 'penalty_duration', 'yield_duration',
		]),
		property: insert('processors_properties', ['id', 'processor_id', 'name', 'value']),
		node: insert('nodes_info', ['id', 'address', 'api_port'], 'INSERT OR IGNORE'),
		history: insert('processors_status_history', [
			'processor_id', 'node_id', 'timestamp', 'average_lineage_duration', 'bytes_written', 'output_count',
			'bytes_transferred', 'flow_files_removed', 'bytes_read', 'task_nanos', 'average_task_nanos', 'output_bytes',
			'task_count', 'input_bytes', 'task_millis', 'input_count',
		]),
		target: insert('connections_targets', ['id', 'name', 'type', 'pg_id'], 'INSERT OR IGNORE'),
		connection: insert('connections_info', [
			'id', 'name', 'source_id', 'destination_id', 'is_load_balanced', 'load_balance_strategy',
			'load_balance_partition_attribute', 'load_balance_compression', 'load_balance_status',
			'back_pressure_object_threshold', 'back_pressure_data_size_threshold', 'flow_file_expiration', 'pg_id',
			'relationships', 'queued_count', 'queued_bytes', 'percent_used_count', 'percent_used_bytes',
		]),
		bulletin: insert('bulletins', ['level', 'message', 'component_id', 'component_name', 'pg_id', 'node_address', 'time']),
		event: insert('provenance_events', [
			'event_time', 'event_duration', 'lineage_duration', 'event_type', 'flowfile_uuid', 'flowfile_size_bytes',
			'pg_id', 'processor_id', 'content_equal', 'node_id', 'nifi_event_id', 'relationship', 'details',
		], 'INSERT OR IGNORE'),
		attribute: insert('provenance_events_attributes', ['event_id', 'flowfile_uuid', 'name', 'value']),
		relationship: insert('provenance_events_flowfile_relationships', ['event_id', 'parent_flowfile_uuid', 'child_flowfile_uuid'], 'INSERT OR IGNORE'),
		issue: insert('collection_issues', ['step', 'component_id', 'component_name', 'message']),
	};
	const hasProcessor = db.prepare('SELECT 1 FROM processors_info WHERE id = ?');

	const saveProcessor = (processor: Processor, groupId: string): void => {
		statements.processor.run(
			processor.id, processor.name, processor.type, processor.runDurationMs, processor.concurrentTasks,
			processor.schedulingStrategy, processor.runSchedule, processor.execution, processor.comments, groupId,
			processor.status, processor.validationErrors.join('\n') || null, processor.penaltyDuration, processor.yieldDuration
		);
		for (const [name, value] of Object.entries(processor.properties)) {
			statements.property.run(md5(`${processor.id}:${name}`), processor.id, name, value);
		}
	};

	const saveTarget = (end: Endpoint): void => {
		statements.target.run(end.id, end.name, end.type, end.groupId);
	};

	const saveConnection = (connection: Connection): void => {
		saveTarget(connection.source);
		saveTarget(connection.destination);
		statements.connection.run(
			connection.id, connection.name || 'NO_NAME', connection.source.id, connection.destination.id,
			connection.loadBalance ? 1 : 0, connection.loadBalance?.strategy ?? null,
			connection.loadBalance?.partitionAttribute ?? null, connection.loadBalance?.compression ?? null,
			connection.loadBalance?.status ?? null, connection.backPressureCount, connection.backPressureSize,
			connection.expiration ?? NEVER_EXPIRES, connection.groupId, connection.relationships.join(', ') || null,
			connection.queuedCount, connection.queuedBytes, connection.percentUsedCount, connection.percentUsedBytes
		);
	};

	const saveEvent = (event: ProvenanceEvent): boolean => {
		// NiFi can report a node that has no metrics yet, so make sure it exists.
		if (event.nodeId) statements.node.run(event.nodeId, event.nodeAddress ?? 'unknown', 0);
		const processorId = event.componentId && hasProcessor.get(event.componentId) ? event.componentId : null;
		const { changes, lastInsertRowid } = statements.event.run(
			event.time, event.durationMs, event.lineageMs, event.type, event.flowFileUuid, event.sizeBytes, event.groupId,
			processorId, event.contentEqual === null ? null : Number(event.contentEqual), event.nodeId, event.eventId,
			event.relationship, event.details
		);
		if (changes === 0) return false;
		for (const { name, value } of event.attributes) statements.attribute.run(lastInsertRowid, event.flowFileUuid, name, value);
		for (const child of event.childUuids) statements.relationship.run(lastInsertRowid, event.flowFileUuid, child);
		for (const parent of event.parentUuids) statements.relationship.run(lastInsertRowid, parent, event.flowFileUuid);
		return true;
	};

	const saveHistoryPoint = (processorId: string, nodeId: string, p: StatusPoint): void => {
		statements.history.run(
			processorId, nodeId, p.timestamp, p.averageLineageMs, p.bytesWritten, p.outputCount, p.bytesTransferred,
			p.flowFilesRemoved, p.bytesRead, p.taskNanos, p.averageTaskNanos, p.outputBytes, p.taskCount, p.inputBytes,
			p.taskMillis, p.inputCount
		);
	};

	return {
		saveInfo: db.transaction((info: Readonly<Record<string, string | number | null>>) => {
			for (const [key, value] of Object.entries(info)) statements.info.run(key, value === null ? null : String(value));
		}),
		saveGroup: db.transaction((flow: GroupFlow) => {
			statements.group.run(
				flow.id, flow.name, flow.parentId, flow.path.map(crumb => crumb.name).join(' / '), Math.max(flow.path.length - 1, 0),
				null, null, null, null
			);
			// By its own account it may already be in another group, which is not stored yet, or never will be.
			for (const processor of flow.processors) saveProcessor(processor, flow.id);
			for (const connection of flow.connections) saveConnection(connection);
			// The details of a child are only listed in its parent, which is always saved first.
			for (const child of flow.groups) {
				statements.group.run(
					child.id, child.name, flow.id, [...flow.path.map(crumb => crumb.name), child.name].join(' / '), flow.path.length,
					child.comments || null, child.version?.flowName ?? null, child.version?.version ?? null, child.version?.state ?? null
				);
			}
		}),
		saveHistory: db.transaction((processorId: string, history: StatusHistory) => {
			statements.node.run(TOTAL_NODE_ID, 'no_address', 0);
			for (const point of history.total) saveHistoryPoint(processorId, TOTAL_NODE_ID, point);
			for (const node of history.nodes) {
				statements.node.run(node.id, node.address, node.apiPort);
				for (const point of node.points) saveHistoryPoint(processorId, node.id, point);
			}
		}),
		saveBulletins: db.transaction((bulletins: readonly Bulletin[]) => {
			for (const b of bulletins) statements.bulletin.run(b.level, b.message, b.sourceId, b.sourceName, b.groupId, b.nodeAddress, b.time);
		}),
		saveProvenance: db.transaction((events: readonly ProvenanceEvent[]) => events.filter(saveEvent).length),
		saveIssue: issue => void statements.issue.run(issue.step, issue.componentId, issue.componentName, issue.message),
		finish: () => {
			db.exec(INDEXES);
			db.pragma('optimize');
			db.pragma('journal_mode = DELETE');
			db.close();
		},
		abandon: () => void db.close(),
	};
}

function md5(value: string): string {
	return createHash('md5').update(value).digest('hex');
}
