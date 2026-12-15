import { useEffect, useState, type ReactElement } from 'react';
import { useWorkspace } from '../app-context.js';
import { Empty, Failure, Loading } from '../components/feedback.js';
import { dateTime, plural } from '../format.js';
import { linkTo, navigate } from '../hooks/use-route.js';
import { Icon, type IconName } from '../icons.js';
import type { AnalysisInfo, AnalysisState } from '../types.js';
import { AnalysisView } from './AnalysisView.js';
import { StartDialog } from './StartDialog.js';

export function AnalysesPage({ analysisId }: { readonly analysisId: string | null }): ReactElement {
	const { analyses, app } = useWorkspace();
	const [isStarting, setStarting] = useState(false);
	const list = analyses.data?.toSorted((a, b) => b.createdAt - a.createdAt) ?? [];
	const shown = list.find(analysis => analysis.id === analysisId) ?? (analysisId ? null : list[0] ?? null);
	const isListBehind = useIsListBehind(analysisId, analyses.updatedAt);
	// From here on the page stays with this analysis, also when an AI client starts another one.
	const shownId = shown?.id;
	useEffect(() => {
		if (analysisId === null && shownId) navigate({ page: 'analyses', analysisId: shownId }, { replace: true });
	}, [analysisId, shownId]);
	const startButton = <button type="button" className="button primary" onClick={() => setStarting(true)}><Icon name="plus" size={14} />New analysis</button>;

	return (
		<div className="split">
			<aside className="side">
				<header className="side-head"><h1>Analyses</h1>{startButton}</header>
				<Failure error={analyses.error} onRetry={analyses.reload} />
				<ul className="run-list">
					{list.map(analysis => <RunItem key={analysis.id} analysis={analysis} isCurrent={analysis.id === shown?.id} />)}
				</ul>
				{list.length > 0 && <p className="side-note muted">Analyses are deleted {plural(app.analysisTtlHours, 'hour')} after they finish, and when NiFi Analyzer restarts. Download the ones you want to keep.</p>}
			</aside>
			<section className="content">
				{shown && <AnalysisView key={shown.id} analysisId={shown.id} onAgain={() => setStarting(true)} />}
				{!shown && (!analyses.data || isListBehind) && !analyses.error && <Loading />}
				{!shown && analyses.data && !isListBehind && (analysisId
					? <Empty icon="analyze" title="This analysis is gone"><p>It was deleted or has expired. Start a new one to see the current state of the flow.</p>{startButton}</Empty>
					: (
						<Empty icon="analyze" title="Find what slows your flow down">
							<p>An analysis reads the flow, its history and its events from NiFi, and points out full queues, overloaded processors and errors. It only reads: nothing in NiFi changes.</p>
							{startButton}
						</Empty>
					))}
			</section>
			{isStarting && <StartDialog onClose={() => setStarting(false)} />}
		</div>
	);
}

/**
 * An analysis that was just started is missing from a list that was loaded before. Only a list
 * loaded after the page asked for it can tell that it is gone.
 */
function useIsListBehind(analysisId: string | null, updatedAt: number | null): boolean {
	const [asked, setAsked] = useState({ analysisId, at: Date.now() });
	if (asked.analysisId !== analysisId) setAsked({ analysisId, at: Date.now() });
	return analysisId !== null && (updatedAt === null || updatedAt < asked.at);
}

const STATES: Readonly<Record<AnalysisState, { readonly icon: IconName; readonly tone: string; readonly text: string }>> = {
	queued: { icon: 'clock', tone: '', text: 'Waiting to start' },
	running: { icon: 'validating', tone: '', text: 'Running' },
	completed: { icon: 'check', tone: 'good', text: 'Finished' },
	failed: { icon: 'critical', tone: 'critical', text: 'Failed' },
	cancelled: { icon: 'stopped', tone: 'stopped', text: 'Cancelled' },
};

function RunItem({ analysis, isCurrent }: { readonly analysis: AnalysisInfo; readonly isCurrent: boolean }): ReactElement {
	const { icon, tone, text } = STATES[analysis.state];
	const { summary } = analysis;
	return (
		<li>
			<a className="run" aria-current={isCurrent ? 'true' : undefined} {...linkTo({ page: 'analyses', analysisId: analysis.id })}>
				<span className={`state ${tone}`}><Icon name={icon} size={15} label={text} className={analysis.state === 'running' ? 'spin' : ''} /></span>
				<span>
					<strong>{summary?.groupName ?? (analysis.request.groupId === 'root' ? 'Whole flow' : 'Process group')}</strong>
					<span className="muted">{dateTime(analysis.createdAt)}{summary ? `, ${plural(summary.processors, 'processor')}` : `, ${text.toLowerCase()}`}</span>
				</span>
			</a>
		</li>
	);
}

