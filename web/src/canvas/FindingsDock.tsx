import type { ReactElement } from 'react';
import { api } from '../api.js';
import { useWorkspace } from '../app-context.js';
import { Failure } from '../components/feedback.js';
import { SeverityIcon } from '../components/status.js';
import { ago, plural } from '../format.js';
import { useAction } from '../hooks/use-action.js';
import type { Resource } from '../hooks/use-resource.js';
import { linkTo, navigate } from '../hooks/use-route.js';
import { useStored } from '../hooks/use-stored.js';
import { Icon } from '../icons.js';
import type { AnalysisInfo, AnalysisReport } from '../types.js';

const SHOWN = 6;

interface FindingsDockProps { readonly groupId: string; readonly analysis: AnalysisInfo | null; readonly report: Resource<AnalysisReport> }
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';

/** The latest analysis, next to the flow it is about. */
export function FindingsDock({ groupId, analysis, report }: FindingsDockProps): ReactElement {
	const { app, analyses } = useWorkspace();
	const [isOpen, setOpen] = useStored('findings-open', true, isFlag);
	const running = analyses.data?.find(a => a.state === 'running' || a.state === 'queued');
	const start = useAction(async () => {
		const started = await api.startAnalysis({ groupId, provenanceEvents: app.defaultProvenanceEvents });
		analyses.reload();
		navigate({ page: 'analyses', analysisId: started.id });
	});
	const findings = report.data?.findings ?? [];
	return (
		<section className="dock" aria-label="Findings">
			<h3 className="dock-title">
				<button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
					<Icon name="analyze" size={15} />Findings
					{findings.length > 0 && <span className="count">{findings.length}</span>}
					<Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={14} className="dock-chevron" />
				</button>
			</h3>
			{isOpen && (
				<div className="dock-body">
					{!analysis && !running && <p className="muted">Analyze this flow to see what slows it down, right here on the canvas.</p>}
					<Failure error={report.error} onRetry={report.reload} />
					{report.data && findings.length === 0 && <p className="muted">The latest analysis found no problems.</p>}
					<ul className="dock-findings">
						{findings.slice(0, SHOWN).map(finding => (
							<li key={finding.id}>
								<button type="button" className={finding.severity} onClick={() => navigate({
									page: 'flow', groupId: finding.component.groupId ?? 'root', selected: finding.connectionId ?? finding.component.id,
								})}>
									<SeverityIcon severity={finding.severity} /><span>{finding.title}</span>
								</button>
							</li>
						))}
					</ul>
					{analysis && (
						<p className="dock-note muted">
							{analysis.summary?.groupName}, {ago(analysis.createdAt)}.{' '}
							<a {...linkTo({ page: 'analyses', analysisId: analysis.id })}>{findings.length > SHOWN ? `See all ${plural(findings.length, 'finding')}` : 'Open the report'}</a>
						</p>
					)}
					<Failure error={start.error} />
					{running
						? <a className="button small" {...linkTo({ page: 'analyses', analysisId: running.id })}><Icon name="validating" size={13} className="spin" />Analysis is running</a>
						: <button type="button" className="button small" disabled={start.isRunning} onClick={() => void start.run()}>Analyze this group</button>}
				</div>
			)}
		</section>
	);
}
