import type Database from 'better-sqlite3';
import type { ComponentRef, Finding, ProcessorRow, QueueRow, Severity } from '../shared/api.js';
import { TOTAL_NODE_ID } from './store.js';

/** NiFi's status history reports rolling totals over this window. */
const WINDOW_NANOS = 5 * 60 * 1e9;
const RECENT_MS = 60 * 60_000;
const LOAD_WARNING = 0.7;
const LOAD_CRITICAL = 0.9;
const QUEUE_WARNING_PERCENT = 80;
const QUEUE_FULL_PERCENT = 100;
const QUEUE_WAIT_WARNING_MS = 60_000;
const UNEVEN_RATIO = 3;
const UNEVEN_MIN_FLOWFILES = 1000;
const MAX_FINDINGS_PER_KIND = 25;
const LONGEST_MESSAGE = 300;
const MAX_NAMES = 3;

const SEVERITY_ORDER: Readonly<Record<Severity, number>> = { critical: 0, warning: 1, info: 2 };

/** Columns every query below returns for the component a finding is about. */
const COMPONENT = `p.id, p.name, p.type, p.pg_id AS groupId, IFNULL(g.path, '') AS groupPath`;
const COMPONENT_JOIN = `LEFT JOIN process_groups g ON g.id = p.pg_id`;

/**
 * Averages of the last hour of collected history: long enough to even out spikes, short
 * enough that a quiet night does not hide a busy day. `load` divides the time spent in tasks by the time
 * available to them: five minutes for each concurrent task on each node that runs it.
 */
const PROCESSOR_LOAD = `
	SELECT ${COMPONENT}, IFNULL(p.run_status, '') AS status, p.concurrent_tasks AS concurrentTasks,
		IFNULL(AVG(h.task_count), 0) AS tasks,
		IFNULL(SUM(h.task_nanos) * 1.0 / NULLIF(SUM(h.task_count), 0) / 1e6, 0) AS averageTaskMs,
		IFNULL(AVG(h.task_nanos) / (${WINDOW_NANOS} * MAX(p.concurrent_tasks, 1) *
			CASE WHEN p.execution = 'PRIMARY_NODE' THEN 1 ELSE (SELECT MAX(COUNT(*), 1) FROM nodes_info WHERE id <> '${TOTAL_NODE_ID}') END), 0) AS load,
		IFNULL(AVG(h.input_count), 0) AS inCount, IFNULL(AVG(h.output_count), 0) AS outCount,
		IFNULL(AVG(h.bytes_read), 0) AS bytesRead, IFNULL(AVG(h.bytes_written), 0) AS bytesWritten,
		IFNULL(AVG(NULLIF(h.average_lineage_duration, 0)), 0) AS averageLineageMs
	FROM processors_info p ${COMPONENT_JOIN}
	LEFT JOIN processors_status_history h ON h.processor_id = p.id AND h.node_id = '${TOTAL_NODE_ID}'
		AND h.timestamp >= (SELECT MAX(timestamp) FROM processors_status_history) - ${RECENT_MS}
	GROUP BY p.id`;

export function readProcessorRows(db: Database.Database, limit: number): ProcessorRow[] {
	return db.prepare<[number], ProcessorRow>(`${PROCESSOR_LOAD} ORDER BY load DESC, averageTaskMs DESC, p.name LIMIT ?`).all(limit);
}

export function readQueueRows(db: Database.Database, limit: number): QueueRow[] {
	return db.prepare<[number], QueueRow>(`
		SELECT c.id, c.name, c.pg_id AS groupId, IFNULL(g.path, '') AS groupPath, s.name AS source, d.name AS destination,
			c.queued_count AS queuedCount, c.queued_bytes AS queuedBytes,
			MAX(c.percent_used_count, c.percent_used_bytes) AS percentUsed
		FROM connections_info c
		JOIN connections_targets s ON s.id = c.source_id
		JOIN connections_targets d ON d.id = c.destination_id
		LEFT JOIN process_groups g ON g.id = c.pg_id
		ORDER BY percentUsed DESC, c.queued_count DESC LIMIT ?`).all(limit);
}

/** Problems worth a person's attention, worst first. */
export function readFindings(db: Database.Database): Finding[] {
	const groupsAround = readGroupsAround(db);
	return [
		...fullQueues(db),
		...overloadedProcessors(db),
		...failingComponents(db),
		...invalidProcessors(db),
		...unreadQueues(db),
		...longWaits(db),
		...unevenNodes(db),
	].map(finding => ({ ...finding, groupIds: groupsAround(finding.component.groupId) }))
		.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

/** Names can repeat, so the page needs the ids to tell which groups a finding is inside of. */
function readGroupsAround(db: Database.Database): (groupId: string | null) => readonly string[] {
	const parents = new Map(db.prepare<[], { id: string; parentId: string | null }>('SELECT id, parent_id AS parentId FROM process_groups').all()
		.map(row => [row.id, row.parentId]));
	const around = (id: string | null, inside: readonly string[]): readonly string[] =>
		id === null || !parents.has(id) || inside.includes(id) ? inside : around(parents.get(id) ?? null, [...inside, id]);
	return groupId => around(groupId, []);
}

type ComponentColumns = ComponentRef;
type LocalFinding = Omit<Finding, 'groupIds'>;

function toComponent({ id, name, type, groupId, groupPath }: ComponentColumns): ComponentRef {
	return { id, name, type, groupId, groupPath };
}

interface FullQueue {
	readonly id: string;
	readonly sourceId: string;
	readonly sourceName: string;
	readonly destinationId: string;
	readonly queued: number;
	readonly percent: number;
}

/**
 * A full queue stops the step before it, which fills the queue before that, and so on.
 * Only the last step of such a chain needs work, so full queues are reported there.
 */
function fullQueues(db: Database.Database): LocalFinding[] {
	const queues = db.prepare<[number], FullQueue>(`
		SELECT c.id, s.id AS sourceId, s.name AS sourceName, c.destination_id AS destinationId, c.queued_count AS queued,
			MAX(c.percent_used_count, c.percent_used_bytes) AS percent
		FROM connections_info c JOIN connections_targets s ON s.id = c.source_id
		WHERE percent >= ? ORDER BY percent DESC, queued DESC`).all(QUEUE_WARNING_PERCENT);
	const target = db.prepare<[string], ComponentColumns>(`
		SELECT t.id, t.name, IFNULL(p.type, t.type) AS type, t.pg_id AS groupId, IFNULL(g.path, '') AS groupPath
		FROM connections_targets t LEFT JOIN processors_info p ON p.id = t.id LEFT JOIN process_groups g ON g.id = t.pg_id
		WHERE t.id = ?`);

	const full = queues.filter(queue => queue.percent >= QUEUE_FULL_PERCENT);
	const isLast = lastSteps(full);
	const reported = queues.filter(queue => isLast(queue.destinationId));

	return [...Map.groupBy(reported, queue => queue.destinationId)].slice(0, MAX_FINDINGS_PER_KIND).flatMap(([id, inputs]) => {
		const component = target.get(id);
		const fullest = inputs[0];
		if (!component || !fullest) return [];
		const isFull = fullest.percent >= QUEUE_FULL_PERCENT;
		const waiting = inputs.reduce((sum, queue) => sum + queue.queued, 0);
		const stopped = isFull ? blockedBefore(id, full) : [];
		return [{
			id: `back-pressure:${id}`,
			severity: isFull ? 'critical' : 'warning',
			kind: 'back-pressure',
			title: isFull ? `“${component.name}” cannot keep up and blocks the flow` : `“${component.name}” is falling behind`,
			detail: isFull
				? `${count(waiting)} FlowFiles wait for it and the queue is full. This holds back ${list(stopped)}.`
				: `${count(waiting)} FlowFiles wait for it. Its queue is ${fullest.percent}% full.`,
			advice: 'Give it more concurrent tasks, or find out what it waits for. Raising the queue limit only hides the problem.',
			component: toComponent(component),
			connectionId: fullest.id,
		} satisfies LocalFinding];
	});
}

/**
 * Tells whether nothing further on holds a step back. In a loop of full queues every step
 * waits for the next one, so all of them count as last unless the loop is blocked itself.
 */
function lastSteps(full: readonly FullQueue[]): (id: string) => boolean {
	const bySource = Map.groupBy(full, queue => queue.sourceId);
	const after = (id: string): ReadonlySet<string> => {
		const reached = new Set<string>();
		const open = [id];
		for (let next = open.pop(); next !== undefined; next = open.pop()) {
			const following = (bySource.get(next) ?? []).map(queue => queue.destinationId).filter(destination => !reached.has(destination));
			for (const destination of following) reached.add(destination);
			open.push(...following);
		}
		return reached;
	};
	return id => [...after(id)].every(later => after(later).has(id));
}

/** Names of the steps held back by the full queues leading to `id`, nearest first. */
function blockedBefore(id: string, full: readonly FullQueue[]): string[] {
	const names = new Map<string, string>();
	let frontier: readonly string[] = [id];
	while (frontier.length > 0) {
		const sources = full.filter(queue => frontier.includes(queue.destinationId) && !names.has(queue.sourceId));
		for (const queue of sources) names.set(queue.sourceId, queue.sourceName);
		frontier = sources.map(queue => queue.sourceId);
	}
	return [...names.values()];
}

function overloadedProcessors(db: Database.Database): LocalFinding[] {
	const rows = db.prepare<[number, number], ProcessorRow>(`SELECT * FROM (${PROCESSOR_LOAD}) WHERE load >= ? ORDER BY load DESC LIMIT ?`).all(LOAD_WARNING, MAX_FINDINGS_PER_KIND);
	return rows.map(row => ({
		id: `overloaded:${row.id}`,
		severity: row.load >= LOAD_CRITICAL ? 'critical' : 'warning',
		kind: 'overloaded',
		title: `“${row.name}” has no spare capacity`,
		detail: `It is busy ${percent(row.load)} of the time. One task takes ${duration(row.averageTaskMs)} on average, with ${row.concurrentTasks} concurrent ${row.concurrentTasks === 1 ? 'task' : 'tasks'}.`,
		advice: 'Raise its concurrent tasks if the threads and the system behind it can take it. If one task is slow because it waits for another system, look there.',
		component: toComponent(row),
		connectionId: null,
	}));
}

function failingComponents(db: Database.Database): LocalFinding[] {
	const rows = db.prepare<[number], ComponentColumns & { times: number; message: string }>(`
		SELECT b.component_id AS id, IFNULL(p.name, IFNULL(b.component_name, 'Unknown')) AS name, IFNULL(p.type, '') AS type,
			IFNULL(p.pg_id, b.pg_id) AS groupId, IFNULL(g.path, '') AS groupPath, COUNT(*) AS times,
			(SELECT message FROM bulletins WHERE component_id = b.component_id AND level = 'ERROR' ORDER BY id DESC LIMIT 1) AS message
		FROM bulletins b
		LEFT JOIN processors_info p ON p.id = b.component_id
		LEFT JOIN process_groups g ON g.id = IFNULL(p.pg_id, b.pg_id)
		WHERE b.level = 'ERROR' AND b.component_id IS NOT NULL
		GROUP BY b.component_id ORDER BY times DESC LIMIT ?`).all(MAX_FINDINGS_PER_KIND);
	return rows.map(row => ({
		id: `errors:${row.id}`,
		severity: 'critical',
		kind: 'errors',
		title: `“${row.name}” reports errors`,
		detail: `${count(row.times)} in the last five minutes. Latest: ${shorten(withoutComponentPrefix(row.message))}`,
		advice: 'Read the message, then check the settings and the system it talks to. Make sure its failure relationship leads somewhere.',
		component: toComponent(row),
		connectionId: null,
	}));
}

function invalidProcessors(db: Database.Database): LocalFinding[] {
	const rows = db.prepare<[number], ComponentColumns & { errors: string | null }>(`
		SELECT ${COMPONENT}, p.validation_errors AS errors FROM processors_info p ${COMPONENT_JOIN}
		WHERE p.run_status = 'Invalid' ORDER BY g.path, p.name LIMIT ?`).all(MAX_FINDINGS_PER_KIND);
	return rows.map(row => ({
		id: `invalid:${row.id}`,
		severity: 'warning',
		kind: 'invalid',
		title: `“${row.name}” is not set up correctly`,
		detail: shorten(row.errors?.split('\n')[0] ?? 'NiFi marks it as invalid.'),
		advice: 'It cannot start like this. Fix the setting, or disable it if it is not needed.',
		component: toComponent(row),
		connectionId: null,
	}));
}

function unreadQueues(db: Database.Database): LocalFinding[] {
	const rows = db.prepare<[number], ComponentColumns & { connectionId: string; queued: number; status: string }>(`
		SELECT ${COMPONENT}, p.run_status AS status, MIN(c.id) AS connectionId, SUM(c.queued_count) AS queued
		FROM processors_info p JOIN connections_info c ON c.destination_id = p.id ${COMPONENT_JOIN}
		WHERE p.run_status IN ('Stopped', 'Disabled', 'Invalid') AND c.queued_count > 0
		GROUP BY p.id ORDER BY queued DESC LIMIT ?`).all(MAX_FINDINGS_PER_KIND);
	return rows.map(row => ({
		id: `unread-queue:${row.id}`,
		severity: 'warning',
		kind: 'unread-queue',
		title: `FlowFiles wait for “${row.name}”, which is not running`,
		detail: `${count(row.queued)} FlowFiles are queued and it is ${row.status.toLowerCase()}.`,
		advice: 'Start it, or empty the queue in NiFi if the data is not needed.',
		component: toComponent(row),
		connectionId: row.connectionId,
	}));
}

/**
 * From each processor to the next ones. Processors in different groups are connected through
 * ports, and funnels can sit in between as well, so those are followed until a processor comes.
 */
const HOPS = `
	WITH RECURSIVE hops (source_id, id, connection_id) AS (
		SELECT c.source_id, c.destination_id, c.id FROM connections_info c JOIN processors_info p ON p.id = c.source_id
		UNION
		SELECT h.source_id, c.destination_id, c.id
		FROM hops h JOIN connections_targets t ON t.id = h.id AND t.type <> 'PROCESSOR' JOIN connections_info c ON c.source_id = h.id
	)`;

/** FlowFiles that are much older after a step than before it have been waiting in between. */
function longWaits(db: Database.Database): LocalFinding[] {
	const rows = db.prepare<[number, number], ComponentColumns & { connectionId: string; sourceId: string; source: string; wait: number }>(`
		${HOPS}
		SELECT ${COMPONENT}, MIN(hops.connection_id) AS connectionId, s.id AS sourceId, s.name AS source,
			AVG(dh.average_lineage_duration - sh.average_lineage_duration) AS wait
		FROM hops
		JOIN processors_info p ON p.id = hops.id
		JOIN processors_info s ON s.id = hops.source_id ${COMPONENT_JOIN}
		JOIN processors_status_history sh ON sh.processor_id = s.id AND sh.node_id = '${TOTAL_NODE_ID}'
		JOIN processors_status_history dh ON dh.processor_id = p.id AND dh.node_id = '${TOTAL_NODE_ID}'
			-- The same minute, written so that the index can be used.
			AND dh.timestamp BETWEEN sh.timestamp / 60000 * 60000 AND sh.timestamp / 60000 * 60000 + 59999
		WHERE sh.average_lineage_duration > 0 AND dh.average_lineage_duration > 0
		GROUP BY s.id, p.id HAVING wait >= ? ORDER BY wait DESC LIMIT ?`).all(QUEUE_WAIT_WARNING_MS, MAX_FINDINGS_PER_KIND);
	return rows.map(row => ({
		// Names repeat; ids do not.
		id: `queue-wait:${row.connectionId}:${row.sourceId}`,
		severity: 'warning',
		kind: 'queue-wait',
		title: `FlowFiles wait long before “${row.name}”`,
		detail: `On average ${duration(row.wait)} pass between “${row.source}” and “${row.name}”.`,
		advice: `“${row.name}” does not keep up, or it runs on a long schedule. Check its schedule and its concurrent tasks.`,
		component: toComponent(row),
		connectionId: row.connectionId,
	}));
}

function unevenNodes(db: Database.Database): LocalFinding[] {
	const rows = db.prepare<[number, number, number], ComponentColumns & { busiest: number; mean: number; address: string }>(`
		WITH per_node AS (
			SELECT h.processor_id, h.node_id, AVG(h.input_count) AS handled
			FROM processors_status_history h WHERE h.node_id <> '${TOTAL_NODE_ID}' GROUP BY h.processor_id, h.node_id
		), spread AS (
			SELECT processor_id, MAX(handled) AS busiest, AVG(handled) AS mean, node_id
			FROM per_node GROUP BY processor_id HAVING COUNT(*) > 1
		)
		SELECT ${COMPONENT}, spread.busiest, spread.mean, IFNULL(n.address, '') AS address
		FROM spread JOIN processors_info p ON p.id = spread.processor_id ${COMPONENT_JOIN}
		LEFT JOIN nodes_info n ON n.id = spread.node_id
		WHERE p.execution <> 'PRIMARY_NODE' AND busiest >= ? AND busiest >= mean * (
			SELECT MIN(?, (COUNT(*) + 1) / 2.0) FROM nodes_info WHERE id <> '${TOTAL_NODE_ID}')
		ORDER BY busiest / mean DESC LIMIT ?`).all(UNEVEN_MIN_FLOWFILES, UNEVEN_RATIO, MAX_FINDINGS_PER_KIND);
	return rows.map(row => ({
		id: `uneven-nodes:${row.id}`,
		severity: 'info',
		kind: 'uneven-nodes',
		title: `One node does most of the work of “${row.name}”`,
		detail: `${row.address} handles ${count(row.busiest)} FlowFiles in five minutes. The average per node is ${count(row.mean)}.`,
		advice: 'Set load balancing on the connection before it, for example Round robin.',
		component: toComponent(row),
		connectionId: null,
	}));
}

function count(value: number): string {
	return Math.round(value).toLocaleString('en-US');
}

function list(names: readonly string[]): string {
	const shown = names.slice(0, MAX_NAMES).map(name => `“${name}”`);
	const hidden = names.length - shown.length;
	return hidden > 0 ? `${shown.join(', ')} and ${hidden} more` : shown.join(', ');
}

function percent(ratio: number): string {
	return `${Math.min(Math.round(ratio * 100), 100)}%`;
}

function duration(ms: number): string {
	if (ms < 1) return 'less than 1 ms';
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
	if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)} min`;
	return `${(ms / 3_600_000).toFixed(1)} h`;
}

/** NiFi starts every message with `PutFile[id=...] `, which repeats what is already shown. */
function withoutComponentPrefix(message: string): string {
	return message.replace(/^\w+\[id=[^\]]*\]\s*/, '');
}

function shorten(text: string): string {
	return text.length > LONGEST_MESSAGE ? `${text.slice(0, LONGEST_MESSAGE)}…` : text;
}
