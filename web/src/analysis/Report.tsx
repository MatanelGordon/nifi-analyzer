import { useState, type ReactElement } from 'react';
import { DataTable, type Column } from '../components/data-table.js';
import { Empty } from '../components/feedback.js';
import { RunStatusLabel, SeverityLabel, toRunStatus } from '../components/status.js';
import { Tabs } from '../components/tabs.js';
import { bytes, count, duration, percent } from '../format.js';
import { linkTo } from '../hooks/use-route.js';
import { Icon } from '../icons.js';
import type { AnalysisDetails, AnalysisReport, Finding, IssueRow, ProcessorRow, QueueRow, Severity } from '../types.js';

type TabKey = 'findings' | 'processors' | 'queues' | 'issues';

export function Report({ details, report }: { readonly details: AnalysisDetails; readonly report: AnalysisReport }): ReactElement {
	const [tab, setTab] = useState<TabKey>('findings');
	const tabs = [
		{ key: 'findings', label: 'Findings', count: report.findings.length },
		{ key: 'processors', label: 'Processors', count: report.totals.processors },
		{ key: 'queues', label: 'Queues', count: report.totals.queues },
		...(report.issues.length > 0 ? [{ key: 'issues', label: 'Could not be read', count: report.issues.length } as const] : []),
	] as const;
	return (
		<div className="panel">
			<Tabs label="Results" tabs={tabs} selected={tab} onSelect={setTab}>
				{tab === 'findings' && <Findings findings={report.findings} processors={details.summary?.processors ?? report.processors.length} />}
				{tab === 'processors' && <CutOff shown={report.processors.length} total={report.totals.processors} what="processors" order="busiest" />}
				{tab === 'queues' && <CutOff shown={report.queues.length} total={report.totals.queues} what="queues" order="fullest" />}
				{tab === 'processors' && <DataTable label="Processors" rows={report.processors} columns={PROCESSOR_COLUMNS} rowKey={row => row.id} initialSort={{ key: 'load', isDescending: true }} />}
				{tab === 'queues' && <DataTable label="Queues" rows={report.queues} columns={QUEUE_COLUMNS} rowKey={row => row.id} initialSort={{ key: 'percent', isDescending: true }} />}
				{tab === 'issues' && (
					<>
						<p className="panel-note muted">NiFi did not give these, so the results leave them out. Everything else is complete.</p>
						<DataTable label="Could not be read" rows={report.issues} columns={ISSUE_COLUMNS} rowKey={row => `${row.step}:${row.component}:${row.message}`} />
					</>
				)}
			</Tabs>
		</div>
	);
}

/** Sorting only moves what is in the table, so it matters that some are not. */
function CutOff({ shown, total, what, order }: { readonly shown: number; readonly total: number; readonly what: string; readonly order: string }): ReactElement | null {
	if (shown >= total) return null;
	return <p className="panel-note muted">{count(shown)} of {count(total)} {what}, {order} first. The database has all of them.</p>;
}

const SEVERITIES: readonly Severity[] = ['critical', 'warning', 'info'];

function Findings({ findings, processors }: { readonly findings: readonly Finding[]; readonly processors: number }): ReactElement {
	if (findings.length === 0) {
		return (
			<Empty icon="check" title="No problems found">
				<p>{processors === 0 ? 'There are no processors in this group.' : 'No full queues, overloaded processors or errors while NiFi kept its history.'}</p>
			</Empty>
		);
	}
	return (
		<ol className="findings">
			{SEVERITIES.flatMap(severity => findings.filter(finding => finding.severity === severity)).map(finding => (
				<li key={finding.id} className={`finding ${finding.severity}`}>
					<div className="finding-head">
						<SeverityLabel severity={finding.severity} />
						<h3>{finding.title}</h3>
						<a className="button small" aria-label={`Show on canvas: ${finding.component.name}`} {...showOnCanvas(finding.component.groupId, finding.connectionId ?? finding.component.id)}><Icon name="locate" size={13} />Show on canvas</a>
					</div>
					<p>{finding.detail}</p>
					<p className="finding-advice"><strong>Try</strong> {finding.advice}</p>
					<p className="muted finding-place">{finding.component.groupPath}</p>
				</li>
			))}
		</ol>
	);
}

const showOnCanvas = (groupId: string | null, selected: string): ReturnType<typeof linkTo> => linkTo({ page: 'flow', groupId: groupId ?? 'root', selected });

const PROCESSOR_COLUMNS: ReadonlyArray<Column<ProcessorRow>> = [
	{
		key: 'name', title: 'Processor', value: row => row.name,
		render: row => <div className="cell-main"><a className="cell-title" {...showOnCanvas(row.groupId, row.id)}>{row.name}</a><div className="cell-sub">{row.type}, {row.groupPath}</div></div>,
	},
	{ key: 'status', title: 'State', value: row => row.status, render: row => <RunStatusLabel status={toRunStatus(row.status)} /> },
	{
		key: 'load', title: 'Busy', isNumber: true, value: row => row.load,
		render: row => <span className="meter-cell"><span className="meter"><span style={{ width: `${Math.min(100, row.load * 100)}%` }} /></span><span className="meter-value">{percent(row.load)}</span></span>,
	},
	{ key: 'task', title: 'Time per task', isNumber: true, value: row => row.averageTaskMs, render: row => duration(row.averageTaskMs) },
	{ key: 'tasks', title: 'Tasks in 5 min', isNumber: true, value: row => row.tasks, render: row => count(row.tasks) },
	{ key: 'concurrent', title: 'Concurrent tasks', isNumber: true, value: row => row.concurrentTasks, render: row => count(row.concurrentTasks) },
	{ key: 'in', title: 'In', isNumber: true, value: row => row.inCount, render: row => count(row.inCount) },
	{ key: 'out', title: 'Out', isNumber: true, value: row => row.outCount, render: row => count(row.outCount) },
	{ key: 'written', title: 'Written', isNumber: true, value: row => row.bytesWritten, render: row => bytes(row.bytesWritten) },
	{ key: 'age', title: 'FlowFile age', isNumber: true, value: row => row.averageLineageMs, render: row => duration(row.averageLineageMs) },
];

const QUEUE_COLUMNS: ReadonlyArray<Column<QueueRow>> = [
	{
		key: 'name', title: 'Queue', value: row => `${row.source} ${row.destination}`,
		render: row => <div className="cell-main"><a className="cell-title" {...showOnCanvas(row.groupId, row.id)}>{row.source} to {row.destination}</a><div className="cell-sub">{row.name && `${row.name}, `}{row.groupPath}</div></div>,
	},
	{
		key: 'percent', title: 'Full', isNumber: true, value: row => row.percentUsed,
		render: row => <span className="meter-cell"><span className="meter"><span style={{ width: `${Math.min(100, row.percentUsed)}%` }} /></span><span className="meter-value">{Math.round(row.percentUsed)}%</span></span>,
	},
	{ key: 'count', title: 'FlowFiles', isNumber: true, value: row => row.queuedCount, render: row => count(row.queuedCount) },
	{ key: 'bytes', title: 'Size', isNumber: true, value: row => row.queuedBytes, render: row => bytes(row.queuedBytes) },
];

const ISSUE_COLUMNS: ReadonlyArray<Column<IssueRow>> = [
	{ key: 'component', title: 'Component', value: row => row.component ?? '', render: row => row.component ?? '–' },
	{ key: 'message', title: 'What happened', render: row => row.message },
];
