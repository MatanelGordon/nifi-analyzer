import type { ExampleQuery } from '../shared/api.js';

/** Shown next to the query editor. A test runs every one of them against the real schema. */
export const EXAMPLE_QUERIES: readonly ExampleQuery[] = [
	{
		title: 'Slowest processors',
		description: 'Average time of one task, over everything that was collected.',
		sql: `SELECT p.name, p.type, g.path,
  ROUND(SUM(h.task_nanos) / 1e6 / SUM(h.task_count), 1) AS avg_task_ms,
  SUM(h.task_count) AS tasks
FROM processors_status_history h
JOIN processors_info p ON p.id = h.processor_id
LEFT JOIN process_groups g ON g.id = p.pg_id
WHERE h.node_id = 'TOTAL'
GROUP BY p.id
HAVING tasks > 0
ORDER BY avg_task_ms DESC
LIMIT 20;`,
	},
	{
		title: 'Fullest queues',
		description: 'Connections closest to their back pressure limit.',
		sql: `SELECT s.name AS source, d.name AS destination,
  c.queued_count, c.percent_used_count, c.percent_used_bytes
FROM connections_info c
JOIN connections_targets s ON s.id = c.source_id
JOIN connections_targets d ON d.id = c.destination_id
ORDER BY MAX(c.percent_used_count, c.percent_used_bytes) DESC
LIMIT 20;`,
	},
	{
		title: 'Waiting time between processors',
		description: 'How much older FlowFiles get from one processor to the next, also through ports.',
		sql: `WITH RECURSIVE hops (source_id, id) AS (
  SELECT c.source_id, c.destination_id FROM connections_info c JOIN processors_info p ON p.id = c.source_id
  UNION
  SELECT h.source_id, c.destination_id
  FROM hops h
  JOIN connections_targets t ON t.id = h.id AND t.type <> 'PROCESSOR'
  JOIN connections_info c ON c.source_id = h.id
)
SELECT s.name AS source, d.name AS destination,
  ROUND(AVG(dh.average_lineage_duration - sh.average_lineage_duration) / 1000, 1) AS avg_wait_seconds
FROM hops
JOIN processors_info s ON s.id = hops.source_id
JOIN processors_info d ON d.id = hops.id
JOIN processors_status_history sh ON sh.processor_id = s.id AND sh.node_id = 'TOTAL'
JOIN processors_status_history dh ON dh.processor_id = d.id AND dh.node_id = 'TOTAL'
  AND dh.timestamp BETWEEN sh.timestamp / 60000 * 60000 AND sh.timestamp / 60000 * 60000 + 59999
GROUP BY s.id, d.id
ORDER BY avg_wait_seconds DESC
LIMIT 20;`,
	},
	{
		title: 'Work per cluster node',
		description: 'Whether the load is spread evenly. Empty on a standalone NiFi.',
		sql: `SELECT p.name, n.address, SUM(h.input_count) AS flowfiles_in, SUM(h.task_count) AS tasks
FROM processors_status_history h
JOIN processors_info p ON p.id = h.processor_id
JOIN nodes_info n ON n.id = h.node_id
WHERE h.node_id <> 'TOTAL'
GROUP BY p.id, n.id
ORDER BY p.name, flowfiles_in DESC;`,
	},
	{
		title: 'Errors by component',
		description: 'Messages NiFi reported just before the analysis.',
		sql: `SELECT component_name, level, COUNT(*) AS times, MAX(message) AS example
FROM bulletins
WHERE component_id IS NOT NULL
GROUP BY component_id, level
ORDER BY times DESC;`,
	},
	{
		title: 'Where a setting is used',
		description: 'Search all processor properties. Change the text to look for.',
		sql: `SELECT p.name, p.type, pp.name AS property, pp.value
FROM processors_properties pp
JOIN processors_info p ON p.id = pp.processor_id
WHERE pp.value LIKE '%http%'
ORDER BY p.name;`,
	},
	{
		title: 'Events by type',
		description: 'Needs an analysis with provenance.',
		sql: `SELECT p.name, e.event_type, COUNT(*) AS events, ROUND(AVG(e.event_duration), 1) AS avg_ms
FROM provenance_events e
JOIN processors_info p ON p.id = e.processor_id
GROUP BY p.id, e.event_type
ORDER BY events DESC
LIMIT 50;`,
	},
	{
		title: 'Oldest FlowFiles at the end of the flow',
		description: 'FlowFiles that took longest from start to finish. Needs provenance.',
		sql: `SELECT e.flowfile_uuid, p.name AS ended_at,
  ROUND(e.lineage_duration / 1000.0, 1) AS total_seconds,
  datetime(e.event_time / 1000, 'unixepoch') AS ended_utc
FROM provenance_events e
JOIN processors_info p ON p.id = e.processor_id
WHERE e.event_type = 'DROP'
ORDER BY e.lineage_duration DESC
LIMIT 20;`,
	},
];
