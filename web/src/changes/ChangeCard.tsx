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
	failed: { icon: 'critical', tone: 'critical', text: 'Failed' },
};

const OUTCOMES: Readonly<Record<Exclude<ChangeState, 'waiting'>, string>> = {
	running: 'Approved. NiFi is being changed.',
	done: 'Approved and done.',
	rejected: 'Rejected. NiFi was not changed.',
	expired: 'Nobody decided in time. NiFi was not changed.',
	failed: 'Approved, but not everything worked.',
};

interface ChangeCardProps {
	readonly change: ChangeRequest;
	/** The outcome takes the place of the buttons, so that the cards below do not move up under the pointer. */
	readonly isInPlace?: boolean;
}

export function ChangeCard({ change, isInPlace = false }: ChangeCardProps): ReactElement {
	const { icon, tone, text } = STATES[change.state];
	const isWaiting = change.state === 'waiting';
	const outcome = change.state === 'waiting' ? null : OUTCOMES[change.state];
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
				{isInPlace && outcome && <p className="change-outcome muted" role="status">{outcome}</p>}
			</div>
		</article>
	);
}

const STEP_ICONS: Readonly<Record<ChangeStepInfo['state'], IconName | null>> = { waiting: null, running: 'validating', done: 'check', failed: 'critical', skipped: 'minus' };

function ChangeSteps({ steps, isSingle }: { readonly steps: readonly ChangeStepInfo[]; readonly isSingle: boolean }): ReactElement | null {
	// The title of the card already says what the only step does.
	if (isSingle && steps.every(step => step.warnings.length === 0 && !step.result && step.state !== 'skipped')) return null;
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
						</div>
					</li>
				);
			})}
		</ol>
	);
}

/** Approve is never the default button: pressing Enter must not change NiFi. */
function Decision({ change }: { readonly change: ChangeRequest }): ReactElement {
	const { changes } = useWorkspace();
	const [isDecided, setDecided] = useState(false);
	const decide = useAction(async (decision: 'approve' | 'reject') => {
		try {
			await api.decide(change.id, decision);
			setDecided(true);
		} finally {
			changes.reload();
		}
	});
	return (
		<>
			<Failure error={decide.error} />
			<div className="button-row">
				<button type="button" className="button primary" disabled={decide.isRunning || isDecided} onClick={() => void decide.run('approve')}><Icon name="check" size={14} />Approve</button>
				<button type="button" className="button danger" disabled={decide.isRunning || isDecided} onClick={() => void decide.run('reject')}>Reject</button>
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
