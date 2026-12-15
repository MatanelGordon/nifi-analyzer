import { useState, type ReactElement } from 'react';
import { api } from '../api.js';
import { useWorkspace } from '../app-context.js';
import { Dialog } from '../components/dialog.js';
import { Empty, Failure, Loading, Notice } from '../components/feedback.js';
import { bytes, count, dateTime, duration } from '../format.js';
import { useAction } from '../hooks/use-action.js';
import { useResource } from '../hooks/use-resource.js';
import { linkTo, navigate } from '../hooks/use-route.js';
import { Icon } from '../icons.js';
import type { AnalysisDetails, LogLine } from '../types.js';
import { Progress } from './Progress.js';
import { Report } from './Report.js';
import { useAnalysis } from './use-analysis.js';

interface AnalysisViewProps { readonly analysisId: string; readonly onAgain: () => void }

export function AnalysisView({ analysisId, onAgain }: AnalysisViewProps): ReactElement {
	const { analyses } = useWorkspace();
	const { details, log, error } = useAnalysis(analysisId, analyses.reload);
	if (!details) return error ? <div className="centered"><Failure error={error} /></div> : <Loading />;
	return (
		<>
			<AnalysisHead details={details} />
			{error && <div className="content-pad"><Failure error={error} /></div>}
			<Body details={details} log={log} onAgain={onAgain} />
		</>
	);
}

function Body({ details, log, onAgain }: { readonly details: AnalysisDetails; readonly log: readonly LogLine[]; readonly onAgain: () => void }): ReactElement {
	switch (details.state) {
		case 'queued':
		case 'running':
			return <Progress details={details} log={log} />;
		case 'completed':
			return <Completed details={details} log={log} />;
		case 'cancelled':
			return <Empty icon="stopped" title="This analysis was cancelled"><p>Nothing was kept.</p><button type="button" className="button primary" onClick={onAgain}>New analysis</button></Empty>;
		case 'failed':
			return (
				<div className="content-pad stack">
					<Notice tone="error"><strong>The analysis stopped early.</strong> {details.error}</Notice>
					<LogPanel log={log} isOpen />
					<div><button type="button" className="button primary" onClick={onAgain}>New analysis</button></div>
				</div>
			);
	}
}

function Completed({ details, log }: { readonly details: AnalysisDetails; readonly log: readonly LogLine[] }): ReactElement {
	const report = useResource(`report:${details.id}`, signal => api.report(details.id, signal));
	if (report.error) return <div className="content-pad"><Failure error={report.error} onRetry={report.reload} /></div>;
	if (!report.data) return <Loading>Reading the results</Loading>;
	return <div className="content-pad stack"><Report details={details} report={report.data} /><LogPanel log={log} /></div>;
}

function AnalysisHead({ details }: { readonly details: AnalysisDetails }): ReactElement {
	const { analyses } = useWorkspace();
	const [isDeleting, setDeleting] = useState(false);
	const { summary, createdAt, finishedAt, state, sizeBytes } = details;
	const isOver = state !== 'queued' && state !== 'running';
	const cancel = useAction(async () => void await api.cancelAnalysis(details.id));
	const remove = useAction(async () => {
		await api.removeAnalysis(details.id);
		setDeleting(false);
		analyses.reload();
		navigate({ page: 'analyses', analysisId: null }, { replace: true });
	});
	return (
		<header className="content-head">
			<div>
				<h2>{summary?.groupName ?? (details.request.groupId === 'root' ? 'Whole flow' : 'Process group')}</h2>
				<p className="muted">
					{dateTime(createdAt)}{finishedAt !== null && state === 'completed' && `, took ${duration(finishedAt - createdAt)}`}
					{summary && `. ${count(summary.processors)} processors, ${count(summary.connections)} connections, ${count(summary.events)} events`}
				</p>
			</div>
			<div className="button-row">
				{!isOver && <button type="button" className="button" disabled={cancel.isRunning} onClick={() => void cancel.run()}>Cancel</button>}
				{state === 'completed' && (
					<>
						<a className="button" {...linkTo({ page: 'query', analysisId: details.id })}><Icon name="query" size={14} />Query</a>
						<a className="button primary" href={api.downloadUrl(details.id)} download><Icon name="download" size={14} />Download database{sizeBytes !== null && ` (${bytes(sizeBytes)})`}</a>
					</>
				)}
				{isOver && <button type="button" className="icon-button" aria-label="Delete this analysis" title="Delete" onClick={() => setDeleting(true)}><Icon name="trash" /></button>}
			</div>
			{!isOver && <Failure error={cancel.error} />}
			{isDeleting && (
				<Dialog
					title="Delete this analysis?" onClose={() => setDeleting(false)}
					footer={<>
						<button type="button" className="button" onClick={() => setDeleting(false)}>Keep it</button>
						<button type="button" className="button danger" disabled={remove.isRunning} onClick={() => void remove.run()}>Delete</button>
					</>}
				>
					<p>Its database and report will be gone. NiFi itself is not affected.</p>
					<Failure error={remove.error} />
				</Dialog>
			)}
		</header>
	);
}

export function LogPanel({ log, isOpen = false }: { readonly log: readonly LogLine[]; readonly isOpen?: boolean }): ReactElement | null {
	if (log.length === 0) return null;
	return (
		<details className="log" open={isOpen}>
			<summary>What was done ({log.length})</summary>
			<ol>{log.map(line => <li key={line.seq} className={line.level}><time>{new Date(line.at).toLocaleTimeString('en-GB')}</time><span>{line.text}</span></li>)}</ol>
		</details>
	);
}
