import { useEffect, useState, type ReactElement } from 'react';
import { api } from '../api.js';
import { useWorkspace } from '../app-context.js';
import { Failure } from '../components/feedback.js';
import { dateTime, duration, plural } from '../format.js';
import { useAction } from '../hooks/use-action.js';
import { Icon, type IconName } from '../icons.js';
import type { ChangeRequest, ChangeState, ChangeStepInfo } from '../types.js';

const STATES: Readonly<Record<ChangeState, { readonly icon: IconName; readonly tone: string; readonly text: string }>> = {
	waiting: { icon: 'clock', tone: 'warning', text: 'Waiting for you' },
	running: { icon: 'validating', tone: '', text: 'Running' },
	done: { icon: 'check', tone: 'good', text: 'Done' },
	rejected: { icon: 'close', tone: 'stopped', text: 'Rejected' },
	expired: { icon: 'clock', tone: '', text: 'Expired' },
	failed: { icon: 'invalid', tone: 'critical', text: 'Failed' },
};

export function ChangeCard({ change }: { readonly change: ChangeRequest }): ReactElement {
	const { icon, tone, text } = STATES[change.state];
	const isWaiting = change.state === 'waiting';
	return (
		<article className={`panel change ${change.state}`}>
			<header className="panel-head">
				<h3>{change.steps.length === 1 ? change.steps[0]?.summary : plural(change.steps.length, 'step')}</h3>
				<span className={`state ${tone}`}><Icon name={icon} size={14} className={change.state === 'running' ? 'spin' : ''} />{text}</span>
			</header>
			<div className="panel-body stack">
				<p className="muted">
					Asked by {change.requestedBy}, {dateTime(change.createdAt)}
					{change.decidedVia && `. ${change.state === 'rejected' ? 'Rejected' : 'Approved'} ${change.decidedVia === 'web' ? 'on this page' : 'in the AI client'}`}
					{isWaiting && <>. <TimeLeft until={change.expiresAt} /></>}
				</p>
				{change.reason && <blockquote className="change-reason">{change.reason}</blockquote>}
				<ChangeSteps steps={change.steps} isSingle={change.steps.length === 1} />
				{change.error && <Failure error={change.error} />}
				{isWaiting && <Decision change={change} />}
			</div>
		</article>
	);
}

const STEP_ICONS: Readonly<Record<ChangeStepInfo['state'], IconName | null>> = { waiting: null, running: 'validating', done: 'check', failed: 'invalid', skipped: 'minus' };

function ChangeSteps({ steps, isSingle }: { readonly steps: readonly ChangeStepInfo[]; readonly isSingle: boolean }): ReactElement {
	return (
		<ol className={`change-steps ${isSingle ? 'single' : ''}`}>
			{steps.map((step, index) => {
				const icon = STEP_ICONS[step.state];
				return (
					<li key={index} className={step.state}>
						<span className="step-mark">{icon ? <Icon name={icon} size={14} label={step.state} className={step.state === 'running' ? 'spin' : ''} /> : index + 1}</span>
						<div>
							{!isSingle && <p>{step.summary}</p>}
							{step.warnings.map(warning => <p key={warning} className="change-warning"><Icon name="invalid" size={13} />{warning}</p>)}
							{step.result && <p className="muted">{step.result}</p>}
							{step.state === 'skipped' && <p className="muted">Not done, because an earlier step failed.</p>}
							{isSingle && step.warnings.length === 0 && !step.result && <p className="muted">One step, no side effects found.</p>}
						</div>
					</li>
				);
			})}
		</ol>
	);
}

/** Approve is never the default button: pressing Enter must not change NiFi. */
export function Decision({ change, onDecided }: { readonly change: ChangeRequest; readonly onDecided?: () => void }): ReactElement {
	const { changes } = useWorkspace();
	const decide = useAction(async (decision: 'approve' | 'reject') => {
		try {
			await api.decide(change.id, decision);
			onDecided?.();
		} finally {
			changes.reload();
		}
	});
	return (
		<>
			<Failure error={decide.error} />
			<div className="button-row">
				<button type="button" className="button primary" disabled={decide.isRunning} onClick={() => void decide.run('approve')}><Icon name="check" size={14} />Approve</button>
				<button type="button" className="button danger" disabled={decide.isRunning} onClick={() => void decide.run('reject')}>Reject</button>
			</div>
		</>
	);
}

function TimeLeft({ until }: { readonly until: number }): ReactElement {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	const left = Math.max(0, until - now);
	return <span>Expires in {left > 60_000 ? duration(left) : `${Math.ceil(left / 1000)} s`}</span>;
}
