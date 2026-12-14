/**
 * The database people download and query. Tables and columns from version 1 keep their
 * names and meaning; new ones are only added. `llm.md` documents this for AI tools and a
 * test keeps the two in step.
 */
export const TABLES = `
CREATE TABLE analysis_info (
	key VARCHAR NOT NULL PRIMARY KEY,
	value VARCHAR
);

CREATE TABLE process_groups (
	id VARCHAR NOT NULL PRIMARY KEY,
	name VARCHAR NOT NULL,
	parent_id VARCHAR,
	path VARCHAR NOT NULL,
	depth INTEGER NOT NULL,
	comments VARCHAR,
	version_flow_name VARCHAR,
	version VARCHAR,
	version_state VARCHAR
);

CREATE TABLE processors_info (
	id VARCHAR NOT NULL PRIMARY KEY,
	name VARCHAR NOT NULL,
	type VARCHAR NOT NULL,
	run_duration INTEGER NOT NULL,
	concurrent_tasks INTEGER NOT NULL,
	scheduling_strategy TEXT NOT NULL,
	run_schedule VARCHAR NOT NULL,
	execution VARCHAR NOT NULL,
	comments VARCHAR,
	pg_id VARCHAR,
	run_status VARCHAR,
	validation_errors VARCHAR,
	penalty_duration VARCHAR,
	yield_duration VARCHAR,
	FOREIGN KEY (pg_id) REFERENCES process_groups(id) ON DELETE SET NULL
);

CREATE TABLE processors_properties (
	id VARCHAR NOT NULL PRIMARY KEY,
	processor_id VARCHAR NOT NULL,
	name VARCHAR NOT NULL,
	value VARCHAR,
	FOREIGN KEY (processor_id) REFERENCES processors_info(id) ON DELETE CASCADE
);

CREATE TABLE nodes_info (
	id VARCHAR PRIMARY KEY,
	address VARCHAR NOT NULL,
	api_port INTEGER NOT NULL
);

CREATE TABLE processors_status_history (
	processor_id VARCHAR,
	node_id VARCHAR,
	timestamp INTEGER NOT NULL,
	average_lineage_duration REAL NOT NULL DEFAULT 0,
	bytes_written INTEGER NOT NULL DEFAULT 0,
	output_count INTEGER NOT NULL DEFAULT 0,
	bytes_transferred INTEGER NOT NULL DEFAULT 0,
	flow_files_removed INTEGER NOT NULL DEFAULT 0,
	bytes_read INTEGER NOT NULL DEFAULT 0,
	task_nanos INTEGER NOT NULL DEFAULT 0,
	average_task_nanos REAL NOT NULL DEFAULT 0,
	output_bytes INTEGER NOT NULL DEFAULT 0,
	task_count INTEGER NOT NULL DEFAULT 0,
	input_bytes INTEGER NOT NULL DEFAULT 0,
	task_millis INTEGER NOT NULL DEFAULT 0,
	input_count INTEGER NOT NULL DEFAULT 0,
	FOREIGN KEY (processor_id) REFERENCES processors_info(id) ON DELETE CASCADE,
	FOREIGN KEY (node_id) REFERENCES nodes_info(id) ON DELETE CASCADE
);

CREATE TABLE connections_targets (
	id VARCHAR PRIMARY KEY,
	name VARCHAR NOT NULL,
	type VARCHAR NOT NULL,
	pg_id VARCHAR
);

CREATE TABLE connections_info (
	id VARCHAR PRIMARY KEY,
	name VARCHAR NOT NULL,
	source_id VARCHAR NOT NULL,
	destination_id VARCHAR NOT NULL,
	is_load_balanced BOOLEAN NOT NULL,
	load_balance_strategy VARCHAR,
	load_balance_partition_attribute VARCHAR,
	load_balance_compression VARCHAR,
	load_balance_status VARCHAR,
	back_pressure_object_threshold INTEGER,
	back_pressure_data_size_threshold VARCHAR,
	flow_file_expiration VARCHAR,
	pg_id VARCHAR,
	relationships VARCHAR,
	queued_count INTEGER NOT NULL DEFAULT 0,
	queued_bytes INTEGER NOT NULL DEFAULT 0,
	percent_used_count INTEGER NOT NULL DEFAULT 0,
	percent_used_bytes INTEGER NOT NULL DEFAULT 0,
	FOREIGN KEY (source_id) REFERENCES connections_targets(id) ON DELETE CASCADE,
	FOREIGN KEY (destination_id) REFERENCES connections_targets(id) ON DELETE CASCADE
);

CREATE TABLE bulletins (
	id INTEGER PRIMARY KEY,
	level VARCHAR NOT NULL,
	message VARCHAR NOT NULL,
	component_id VARCHAR,
	component_name VARCHAR,
	pg_id VARCHAR,
	node_address VARCHAR,
	time VARCHAR
);

CREATE TABLE provenance_events (
	id INTEGER NOT NULL PRIMARY KEY,
	event_time INTEGER,
	event_duration INTEGER,
	lineage_duration INTEGER,
	event_type VARCHAR,
	flowfile_uuid VARCHAR NOT NULL,
	flowfile_size_bytes INTEGER,
	pg_id VARCHAR,
	processor_id VARCHAR,
	content_equal INTEGER,
	node_id VARCHAR,
	nifi_event_id INTEGER NOT NULL,
	relationship VARCHAR,
	details VARCHAR,
	FOREIGN KEY (processor_id) REFERENCES processors_info(id) ON DELETE SET NULL,
	FOREIGN KEY (node_id) REFERENCES nodes_info(id) ON DELETE SET NULL
);

CREATE TABLE provenance_events_attributes (
	event_id INTEGER NOT NULL,
	flowfile_uuid VARCHAR NOT NULL,
	name VARCHAR NOT NULL,
	value VARCHAR NOT NULL,
	PRIMARY KEY (event_id, name, flowfile_uuid),
	FOREIGN KEY (event_id) REFERENCES provenance_events(id) ON DELETE CASCADE
);

CREATE TABLE provenance_events_flowfile_relationships (
	event_id INTEGER NOT NULL,
	parent_flowfile_uuid VARCHAR NOT NULL,
	child_flowfile_uuid VARCHAR NOT NULL,
	PRIMARY KEY (event_id, parent_flowfile_uuid, child_flowfile_uuid),
	FOREIGN KEY (event_id) REFERENCES provenance_events(id) ON DELETE CASCADE
);

CREATE TABLE collection_issues (
	id INTEGER PRIMARY KEY,
	step VARCHAR NOT NULL,
	component_id VARCHAR,
	component_name VARCHAR,
	message VARCHAR NOT NULL
);
`;

/** Needed while collecting: NULL nodes count as equal, which a plain UNIQUE would not do. */
export const UNIQUE_EVENTS = `
CREATE UNIQUE INDEX idx_provenance_events_node_event ON provenance_events(IFNULL(node_id, ''), nifi_event_id);
`;

/** Created last, because filling a table is much faster without them. */
export const INDEXES = `
CREATE INDEX idx_processors_properties_name ON processors_properties(name);
CREATE INDEX idx_processors_properties_processor ON processors_properties(processor_id);
CREATE INDEX idx_processors_status_history_timestamp ON processors_status_history(timestamp);
CREATE INDEX idx_processors_status_history_processor ON processors_status_history(processor_id, node_id, timestamp);
CREATE INDEX idx_connections_info_source ON connections_info(source_id);
CREATE INDEX idx_connections_info_destination ON connections_info(destination_id);
CREATE INDEX idx_provenance_events_flowfile_uuid ON provenance_events(flowfile_uuid);
CREATE INDEX idx_provenance_events_event_time ON provenance_events(event_time);
CREATE INDEX idx_provenance_events_event_type ON provenance_events(event_type);
CREATE INDEX idx_provenance_events_pg_id ON provenance_events(pg_id);
CREATE INDEX idx_provenance_events_processor ON provenance_events(processor_id);
CREATE INDEX idx_provenance_events_attributes_name ON provenance_events_attributes(name);
`;
