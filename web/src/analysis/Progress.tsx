import type { ReactElement } from 'react';
import { count } from '../format.js';
import { Icon } from '../icons.js';
import type { AnalysisDetails, AnalysisStep, LogLine } from '../types.js';
import { LogPanel } from './AnalysisView.js';

const STEP_NAMES: Readonly<Record<AnalysisStep, string>> = {
	connect: 'Connect to NiFi',
	groups: 'Read the flow',
	metrics: 'Read the history of each processor',
	bulletins: 'Read messages',
	provenance: 'Collect provenance events',
	finish: 'Look for problems',
};

export function Progress({ details, log }: { readonly details: AnalysisDetails; readonly log: readonly LogLine[] }): ReactElement {
	if (details.state === 'queued') {
		return (
			<div className="content-pad stack">
				<p className="progress-note"><Icon name="clock" size={18} />Waiting for another analysis to finish. This one starts on its own.</p>
			</div>
		);
	}
	const current = details.step === null ? -1 : details.steps.indexOf(details.step);
	return (
		<div className="content-pad stack">
			<ol className="steps">
				{details.steps.map((step, index) => (
					<li key={step} className={index < current ? 'done' : index === current ? 'current' : ''} aria-current={index === current ? 'step' : undefined}>
						<span className="step-mark">
							{index < current && <Icon name="check" size={14} label="Done" />}
							{index === current && <Icon name="validating" size={14} className="spin" />}
						</span>
						<span>{STEP_NAMES[step]}</span>
						{index === current && details.done > 0 && (
							<span className="step-count muted">{count(details.done)}{details.total !== null && ` of ${count(details.total)}`}</span>
						)}
						{index === current && details.total !== null && details.total > 0 && (
							<progress max={details.total} value={Math.min(details.done, details.total)} aria-label={STEP_NAMES[step]} />
						)}
					</li>
				))}
			</ol>
			<p className="muted">You can leave this page. The analysis keeps running on the server.</p>
			<LogPanel log={log} isOpen />
		</div>
	);
}
