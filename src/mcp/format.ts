import type { ChangeRequest, AnalysisReport, SqlResult } from '../shared/api.js';
import type { Bulletin, Connection, Endpoint, GroupFlow, Processor, StatusPoint } from '../nifi/model.js';
import type { ProvenanceEvent } from '../nifi/provenance.js';

/**
 * Turns data into short text. Models read this more reliably than NiFi's JSON, and a
 * group that takes 200 KB as JSON fits in a few hundred words.
 */
const MAX_LISTED = 200;
const MAX_TABLE_CELL = 200;

export function bytes(value: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	const power = value > 0 ? Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1) : 0;
	const scaled = value / 1024 ** power;
	return `${power === 0 ? scaled : scaled.toFixed(1)} ${units[power]}`;
}

export function groupOutline(flow: GroupFlow): string {
	const sections = [
		`# ${flow.path.map(crumb => crumb.name).join(' / ')}\nid ${flow.id}`,
		section('Process groups', flow.groups, g =>
			`${g.name}: ${g.running} running, ${g.stopped} stopped, ${g.invalid} invalid, ${g.disabled} disabled, ${g.queuedCount} queued`
			+ `${g.version ? `, version ${g.version.version} of ${g.version.flowName} (${g.version.state})` : ''} · id ${g.id}`),
		section('Processors', flow.processors, p =>
			`${p.name} (${p.type}): ${p.status}${p.validationErrors.length > 0 ? `, ${p.validationErrors.length} problems` : ''}`
			+ `, in ${p.throughput.inCount}, out ${p.throughput.outCount}, ${p.throughput.taskCount} tasks in 5 min · id ${p.id}`),
		section('Ports', flow.ports, p => `${p.name} (${p.kind === 'INPUT_PORT' ? 'input' : 'output'}): ${p.status} · id ${p.id}`),
		section('Connections', flow.connections, c => arrow(c, groupNames(flow))),
		section('Remote process groups', flow.remoteGroups, r => `${r.name}: ${r.targetUri}, ${r.transmitting ? 'transmitting' : 'not transmitting'}`),
	];
	const isEmpty = sections.slice(1).every(text => text === '');
	return isEmpty ? `${sections[0]}\n\nThis group is empty.` : sections.filter(Boolean).join('\n\n');
}

/** Connections to a group end at one of its ports. Without the group's name, “in” says little. */
export function arrow(c: Connection, groups: ReadonlyMap<string, string>): string {
	const nameOf = (end: Endpoint): string => {
		const group = end.groupId === c.groupId ? undefined : groups.get(end.groupId);
		return group ? `${group} / ${end.name}` : end.name;
	};
	const via = c.relationships.length > 0 ? ` --${c.relationships.join(', ')}-->` : ' -->';
	const queue = c.queuedCount > 0 ? ` · ${c.queuedCount} queued (${bytes(c.queuedBytes)}, ${c.percentUsed}% of the limit)` : '';
	return `${nameOf(c.source)}${via} ${nameOf(c.destination)}${queue}`;
}

export function groupNames(flow: GroupFlow): ReadonlyMap<string, string> {
	return new Map([...flow.groups, ...flow.remoteGroups].map(group => [group.id, group.name]));
}

export function processorDetails(p: Processor, path: string, flow: GroupFlow): string {
	const groups = groupNames(flow);
	const properties = Object.entries(p.properties).filter(([, value]) => value !== null);
	const incoming = flow.connections.filter(c => c.destination.id === p.id);
	const outgoing = flow.connections.filter(c => c.source.id === p.id);
	return [
		`# ${p.name} (${p.type})\nin ${path} · id ${p.id}`,
		`Status: ${p.status}`,
		section('Problems', p.validationErrors, text => text),
		`Scheduling: ${p.schedulingStrategy}, every ${p.runSchedule}, ${p.concurrentTasks} concurrent ${p.concurrentTasks === 1 ? 'task' : 'tasks'}, run duration ${p.runDurationMs} ms, ${p.execution === 'PRIMARY_NODE' ? 'primary node only' : 'all nodes'}`,
		`Last 5 minutes: in ${p.throughput.inCount} (${bytes(p.throughput.inBytes)}), out ${p.throughput.outCount} (${bytes(p.throughput.outBytes)}), ${p.throughput.taskCount} tasks taking ${(p.throughput.taskNanos / 1e9).toFixed(1)} s, ${p.throughput.activeThreads} threads active`,
		section('Relationships', p.relationships, r => {
			const targets = outgoing.filter(c => c.relationships.includes(r.name)).map(c => c.destination.name);
			return `${r.name}: ${targets.length > 0 ? `to ${targets.join(', ')}` : r.autoTerminated ? 'auto-terminated' : 'not connected'}`;
		}),
		section('Receives from', incoming, c => arrow(c, groups)),
		section('Properties', properties, ([name, value]) => `${name} = ${cell(value)}`),
		section('Recent messages', p.bulletins, bulletinLine),
		p.comments && `Comments: ${p.comments}`,
	].filter(Boolean).join('\n\n');
}

export function bulletinLine(b: Bulletin): string {
	return `${b.time} ${b.level} ${b.sourceName ?? 'NiFi'}${b.nodeAddress ? ` on ${b.nodeAddress}` : ''}: ${cell(b.message, 600)}`;
}

export function eventLine(e: ProvenanceEvent): string {
	const parts = [
		e.time === null ? 'unknown time' : new Date(e.time).toISOString(),
		e.type ?? 'UNKNOWN',
		`at ${e.componentName ?? e.componentId ?? 'unknown'}`,
		`FlowFile ${e.flowFileUuid}`,
		e.sizeBytes === null ? null : bytes(e.sizeBytes),
		e.relationship ? `to ${e.relationship}` : null,
		e.details,
		e.childUuids.length > 0 ? `children ${e.childUuids.slice(0, 5).join(', ')}${e.childUuids.length > 5 ? ', …' : ''}` : null,
		e.parentUuids.length > 0 ? `parents ${e.parentUuids.slice(0, 5).join(', ')}${e.parentUuids.length > 5 ? ', …' : ''}` : null,
	];
	return parts.filter(Boolean).join(' · ');
}

export function historyTable(points: readonly StatusPoint[]): string {
	return table(
		['time', 'in', 'out', 'tasks', 'avg task ms', 'avg lineage ms', 'read', 'written'],
		points.map(p => [
			new Date(p.timestamp).toISOString().slice(0, 16), p.inputCount, p.outputCount, p.taskCount,
			Math.round(p.averageTaskNanos / 1e6), Math.round(p.averageLineageMs), bytes(p.bytesRead), bytes(p.bytesWritten),
		])
	);
}

export function report(analysisId: string, r: AnalysisReport): string {
	const findings = r.findings.length === 0
		? 'No problems found.'
		: r.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.title}\n   ${f.detail}\n   Try: ${f.advice}\n   ${f.component.groupPath} · id ${f.component.id}`).join('\n');
	const busiest = r.processors.filter(p => p.load > 0).slice(0, 10);
	return [
		`# Analysis of ${r.info.group_name ?? 'the flow'}\nanalysis_id ${analysisId}`,
		findings,
		busiest.length > 0 && `## Busiest processors\n${table(
			['processor', 'type', 'load', 'avg task ms', 'tasks per 5 min', 'concurrent tasks'],
			busiest.map(p => [p.name, p.type, `${Math.round(p.load * 100)}%`, p.averageTaskMs.toFixed(1), Math.round(p.tasks), p.concurrentTasks])
		)}`,
		section('Could not be read', r.issues, issue => `${issue.component ?? issue.step}: ${issue.message}`),
		'For more detail, query this analysis with nifi_query.',
	].filter(Boolean).join('\n\n');
}

export function sqlTable(result: SqlResult): string {
	if (result.rows.length === 0) return 'The query returned no rows.';
	const note = result.truncated ? `\n\nOnly the first ${result.rows.length} rows are shown. Aggregate or add a LIMIT.` : '';
	return `${table(result.columns, result.rows)}${note}`;
}

export function change(request: ChangeRequest): string {
	const steps = request.steps.map((step, i) =>
		`${i + 1}. ${step.summary}${step.state === 'waiting' ? '' : ` — ${step.state}`}${step.result ? `\n   ${step.result}` : ''}`
		+ step.warnings.map(warning => `\n   Note: ${warning}`).join('')
	).join('\n');
	return `${CHANGE_HEADLINES[request.state]}\nchange_id ${request.id}\n\n${steps}`;
}

const CHANGE_HEADLINES: Readonly<Record<ChangeRequest['state'], string>> = {
	waiting: 'Not done yet: a person has to approve this in NiFi Analyzer, on the page Changes. Tell the user, then call nifi_change_status. Do not send the request again.',
	running: 'Approved and running. Call nifi_change_status for the result.',
	done: 'Approved and done.',
	rejected: 'The user rejected this. Nothing was changed. Ask what they would like instead.',
	expired: 'Nobody approved this in time. Nothing was changed.',
	failed: 'Approved, but a step failed. Earlier steps stay in place.',
};

/** What the person sees in their AI client before they accept. */
export function approvalQuestion(request: ChangeRequest): string {
	const steps = request.steps.map((step, i) => `${request.steps.length > 1 ? `${i + 1}. ` : ''}${step.summary}${step.warnings.map(w => `\n   Note: ${w}`).join('')}`);
	return `Allow this change to NiFi?\n\n${steps.join('\n')}${request.reason ? `\n\nReason given: ${request.reason}` : ''}`;
}

function section<T>(title: string, items: readonly T[], line: (item: T) => string): string {
	if (items.length === 0) return '';
	const shown = items.slice(0, MAX_LISTED).map(item => `- ${line(item)}`);
	const hidden = items.length - shown.length;
	return `## ${title}\n${shown.join('\n')}${hidden > 0 ? `\n- and ${hidden} more` : ''}`;
}

export function table(columns: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
	const line = (cells: ReadonlyArray<string | number | null>): string => `| ${cells.map(value => cell(value)).join(' | ')} |`;
	return [line(columns), `|${columns.map(() => '---').join('|')}|`, ...rows.map(line)].join('\n');
}

function cell(value: string | number | null, max = MAX_TABLE_CELL): string {
	const text = String(value ?? '').replaceAll('\n', ' ').replaceAll('|', '\\|');
	return text.length > max ? `${text.slice(0, max)}…` : text;
}
