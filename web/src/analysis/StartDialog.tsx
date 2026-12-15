import { useState, type FormEvent, type ReactElement } from 'react';
import { api } from '../api.js';
import { useWorkspace } from '../app-context.js';
import { Dialog } from '../components/dialog.js';
import { Failure } from '../components/feedback.js';
import { count } from '../format.js';
import { useAction } from '../hooks/use-action.js';
import { useResource } from '../hooks/use-resource.js';
import { navigate } from '../hooks/use-route.js';

const PERIODS = [
	{ hours: 0, label: 'As far back as NiFi remembers' },
	{ hours: 1, label: 'The last hour' },
	{ hours: 6, label: 'The last 6 hours' },
	{ hours: 24, label: 'The last 24 hours' },
	{ hours: 168, label: 'The last 7 days' },
] as const;

export function StartDialog({ onClose }: { readonly onClose: () => void }): ReactElement {
	const { app, analyses } = useWorkspace();
	const root = useResource('group:root', signal => api.group('root', signal));
	const [choice, setChoice] = useState('root');
	const [otherId, setOtherId] = useState('');
	const [hasEvents, setHasEvents] = useState(true);
	const [events, setEvents] = useState(String(app.defaultProvenanceEvents));
	const [hours, setHours] = useState(0);

	const start = useAction(async () => {
		const started = await api.startAnalysis({
			groupId: choice === 'other' ? otherId.trim() : choice,
			provenanceEvents: hasEvents ? Number(events) : 0,
			...(hasEvents && hours > 0 ? { provenanceHours: hours } : {}),
		});
		analyses.reload();
		onClose();
		navigate({ page: 'analyses', analysisId: started.id });
	});
	const submit = (event: FormEvent): void => {
		event.preventDefault();
		void start.run();
	};

	return (
		<Dialog title="New analysis" onClose={onClose}>
			<form className="form" onSubmit={submit}>
				<Failure error={start.error} />
				<div className="field">
					<label htmlFor="group">What to analyze</label>
					<select id="group" className="input" value={choice} onChange={event => setChoice(event.target.value)}>
						<option value="root">The whole flow</option>
						{root.data?.groups.filter(group => group.readable).toSorted((a, b) => a.name.localeCompare(b.name)).map(group => (
							<option key={group.id} value={group.id}>{group.name} ({count(group.running + group.stopped + group.invalid + group.disabled)} components)</option>
						))}
						<option value="other">Another process group, by its id</option>
					</select>
					{root.error && <span className="hint">The process groups could not be listed. {root.error.message} <button type="button" className="link-button" onClick={root.reload}>Try again</button></span>}
				</div>
				{choice === 'other' && (
					<div className="field">
						<label htmlFor="group-id">Process group id</label>
						<input id="group-id" className="input mono" value={otherId} onChange={event => setOtherId(event.target.value)} required maxLength={100} spellCheck={false} autoComplete="off" />
						<span className="hint">NiFi shows it at the end of the address, and in the group’s settings.</span>
					</div>
				)}
				<label className="checkbox">
					<input type="checkbox" checked={hasEvents} onChange={event => setHasEvents(event.target.checked)} />
					<span>Also collect provenance events<br /><span className="muted">What happened to each FlowFile. This takes the most time, and puts some load on NiFi.</span></span>
				</label>
				{hasEvents && (
					<div className="field-pair">
						<div className="field">
							<label htmlFor="events">Events per processor</label>
							<input id="events" className="input" type="number" min={1} max={app.maxProvenanceEvents} step={1} required value={events} onChange={event => setEvents(event.target.value)} />
							<span className="hint">At most this many, newest first.</span>
						</div>
						<div className="field">
							<label htmlFor="period">From</label>
							<select id="period" className="input" value={hours} onChange={event => setHours(Number(event.target.value))}>
								{PERIODS.map(period => <option key={period.hours} value={period.hours}>{period.label}</option>)}
							</select>
						</div>
					</div>
				)}
				<div className="form-foot">
					<button type="button" className="button" onClick={onClose}>Cancel</button>
					<button type="submit" className="button primary" disabled={start.isRunning}>Start analysis</button>
				</div>
			</form>
		</Dialog>
	);
}
