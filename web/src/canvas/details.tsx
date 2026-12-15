import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { api } from '../api.js';
import { useWorkspace } from '../app-context.js';
import { HistoryCharts } from '../charts/HistoryCharts.js';
import { Failure, Notice } from '../components/feedback.js';
import { RunStatusLabel, SeverityLabel } from '../components/status.js';
import { bytes, count, duration, percent, plural } from '../format.js';
import { useResource } from '../hooks/use-resource.js';
import { Icon, type IconName } from '../icons.js';
import { nifiLink } from '../nifi-link.js';
import type { Bulletin, Connection, Finding, GroupFlow, Port, ProcessGroup, Processor, RunStatus } from '../types.js';
import type { Insights } from './insights.js';
import { linkTarget } from './place.js';
import { versionState } from './version.js';

interface DetailsProps {
	readonly flow: GroupFlow;
	readonly selected: string;
	readonly insights: Insights;
	readonly onSelect: (id: string) => void;
	readonly onClose: () => void;
	readonly onOpen: (groupId: string) => void;
}

/** Everything about the selected component. Read only: changes go through NiFi or an approved request. */
export function Details({ flow, selected, insights, onSelect, onClose: close, onOpen }: DetailsProps): ReactElement | null {
	const { session } = useWorkspace();
	const shared = { flow, insights, onSelect, close };

	const processor = flow.processors.find(candidate => candidate.id === selected);
	if (processor) return <ProcessorDetails {...shared} processor={processor} />;
	const connection = flow.connections.find(candidate => candidate.id === selected);
	if (connection) return <ConnectionDetails {...shared} connection={connection} />;
	const group = flow.groups.find(candidate => candidate.id === selected);
	if (group) return <GroupDetails {...shared} group={group} onOpen={onOpen} />;
	const port = flow.ports.find(candidate => candidate.id === selected);
	if (port) return <PortDetails {...shared} port={port} />;
	const remote = flow.remoteGroups.find(candidate => candidate.id === selected);
	if (remote) {
		return (
			<Drawer icon="remote" name={remote.name} type="Remote process group" id={remote.id} link={nifiLink(session, flow.id, { id: remote.id, kind: 'REMOTE_GROUP' })} onClose={close}>
				<Facts facts={[['Address', remote.targetUri], ['State', remote.transmitting ? 'Transmitting' : 'Not transmitting']]} />
			</Drawer>
		);
	}
	return null;
}

interface Shared {
	readonly flow: GroupFlow;
	readonly insights: Insights;
	readonly onSelect: (id: string) => void;
	readonly close: () => void;
}

function ProcessorDetails({ processor: p, flow, insights, onSelect, close }: Shared & { readonly processor: Processor }): ReactElement {
	const { session } = useWorkspace();
	const history = useResource(`history:${p.id}`, signal => api.history(p.id, signal));
	const load = insights.load.get(p.id);
	const t = p.throughput;
	const properties = Object.entries(p.properties).filter(([, value]) => value !== null && value !== '');
	if (!p.readable) return <Unreadable id={p.id} link={nifiLink(session, flow.id, { id: p.id, kind: p.kind })} onClose={close} />;
	return (
		<Drawer icon="processor" name={p.name} type={p.type} id={p.id} status={p.status} link={nifiLink(session, flow.id, { id: p.id, kind: p.kind })} onClose={close}>
			<Findings findings={withoutRepeats(insights.byComponent.get(p.id), p.validationErrors)} />
			<Problems errors={p.validationErrors} />
			<Bulletins bulletins={p.bulletins} />
			<Section title="Last 5 minutes">
				<Facts facts={[
					['In', `${count(t.inCount)} (${bytes(t.inBytes)})`], ['Out', `${count(t.outCount)} (${bytes(t.outBytes)})`],
					['Read / Written', `${bytes(t.readBytes)} / ${bytes(t.writtenBytes)}`], ['Tasks / Time', `${count(t.taskCount)} / ${duration(t.taskNanos / 1e6)}`],
					...(load === undefined ? [] : [['Busy in the analysis', percent(load)] as const]),
				]} />
			</Section>
			<Section title="History">
				<Failure error={history.error} onRetry={history.reload} />
				{history.data ? <HistoryCharts points={history.data} /> : !history.error && <p className="muted">Loading the history</p>}
			</Section>
			<Section title="Scheduling">
				<Facts facts={[
					['Runs', scheduleText(p)], ['Concurrent tasks', String(p.concurrentTasks)], ['On', p.execution === 'PRIMARY_NODE' ? 'Primary node only' : 'All nodes'],
					['Run duration', duration(p.runDurationMs)], ['Penalty / Yield', `${p.penaltyDuration} / ${p.yieldDuration}`],
				]} />
			</Section>
			<Neighbours flow={flow} id={p.id} onSelect={onSelect} />
			{p.relationships.some(r => r.autoTerminated) && (
				<Section title="Ends here"><p>{p.relationships.filter(r => r.autoTerminated).map(r => r.name).join(', ')}</p></Section>
			)}
			{properties.length > 0 && (
				<Section title="Properties">
					<dl className="properties">{properties.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
				</Section>
			)}
			{p.comments && <Section title="Comments"><p>{p.comments}</p></Section>}
		</Drawer>
	);
}

function scheduleText({ schedulingStrategy, runSchedule }: Processor): string {
	if (schedulingStrategy === 'CRON_DRIVEN') return `On the schedule ${runSchedule}`;
	return parseFloat(runSchedule) === 0 ? 'As often as possible' : `Every ${runSchedule}`;
}

function ConnectionDetails({ connection: c, flow, insights, onSelect, close }: Shared & { readonly connection: Connection }): ReactElement {
	const { session } = useWorkspace();
	const limit = [c.backPressureCount === null ? null : plural(c.backPressureCount, 'FlowFile'), c.backPressureSize].filter(Boolean).join(' or ');
	return (
		<Drawer icon="flow" name={c.name || `${c.source.name} to ${c.destination.name}`} type="Connection" id={c.id} link={nifiLink(session, flow.id, { id: c.id, kind: 'CONNECTION' })} onClose={close}>
			<Findings findings={insights.byConnection.get(c.id)} />
			<Section title="Queue">
				<Facts facts={[
					['Queued', `${count(c.queuedCount)} (${bytes(c.queuedBytes)})`], ['FlowFiles against the limit', `${c.percentUsedCount}%`],
					['Size against the limit', `${c.percentUsedBytes}%`], ['Blocks the source at', limit || 'No limit'], ['FlowFiles expire after', c.expiration ?? 'Never'],
					...(c.loadBalance ? [['Spread over nodes', c.loadBalance.strategy.toLowerCase().replaceAll('_', ' ')] as const] : []),
				]} />
			</Section>
			<Section title="Connects">
				<ul className="neighbours">
					{[c.source, c.destination].map((end, i) => (
						<li key={`${end.id}-${i}`}><span className="muted">{i === 0 ? 'From' : 'To'}</span><ComponentLink flow={flow} id={end.id} groupId={end.groupId} name={end.name} onSelect={onSelect} /></li>
					))}
				</ul>
				{c.relationships.length > 0 && <p className="muted">Carries {c.relationships.join(', ')}</p>}
			</Section>
		</Drawer>
	);
}

function GroupDetails({ group: g, flow, insights, close, onOpen }: Shared & { readonly group: ProcessGroup; readonly onOpen: (id: string) => void }): ReactElement {
	const { session } = useWorkspace();
	const t = g.throughput;
	if (!g.readable) return <Unreadable id={g.id} link={nifiLink(session, flow.id, { id: g.id, kind: g.kind })} onClose={close} />;
	return (
		<Drawer icon="group" name={g.name} type="Process group" id={g.id} link={nifiLink(session, flow.id, { id: g.id, kind: g.kind })} onClose={close}>
			<button type="button" className="button primary" onClick={() => onOpen(g.id)}>Open this group</button>
			<Findings findings={insights.byGroup.get(g.id)} isNamed />
			<Bulletins bulletins={g.bulletins} />
			<Section title="Now">
				<Facts facts={[
					['Running', count(g.running)], ['Stopped', count(g.stopped)], ['Invalid', count(g.invalid)], ['Disabled', count(g.disabled)],
					['Queued', `${count(g.queuedCount)} (${bytes(g.queuedBytes)})`],
				]} />
			</Section>
			<Section title="Last 5 minutes">
				<Facts facts={[
					['In', `${count(t.inCount)} (${bytes(t.inBytes)})`],
					['Out', `${count(t.outCount)} (${bytes(t.outBytes)})`], ['Read / Written', `${bytes(t.readBytes)} / ${bytes(t.writtenBytes)}`],
				]} />
			</Section>
			{g.version && <Section title="Version"><Facts facts={[['Flow', g.version.flowName], ['Version', g.version.version], ['State', versionState(g.version).text]]} /></Section>}
			{g.comments && <Section title="Comments"><p>{g.comments}</p></Section>}
		</Drawer>
	);
}

function PortDetails({ port, flow, insights, onSelect, close }: Shared & { readonly port: Port }): ReactElement {
	const { session } = useWorkspace();
	const isInput = port.kind === 'INPUT_PORT';
	return (
		<Drawer icon={isInput ? 'inputPort' : 'outputPort'} name={port.name} type={isInput ? 'Input port' : 'Output port'} id={port.id} status={port.status} link={nifiLink(session, flow.id, { id: port.id, kind: port.kind })} onClose={close}>
			<Findings findings={withoutRepeats(insights.byComponent.get(port.id), port.validationErrors)} />
			<Problems errors={port.validationErrors} />
			<Section title="Last 5 minutes">
				<Facts facts={[['In', `${count(port.throughput.inCount)} (${bytes(port.throughput.inBytes)})`], ['Out', `${count(port.throughput.outCount)} (${bytes(port.throughput.outBytes)})`]]} />
			</Section>
			<Neighbours flow={flow} id={port.id} onSelect={onSelect} />
		</Drawer>
	);
}

function Unreadable({ id, link, onClose }: { readonly id: string; readonly link: string; readonly onClose: () => void }): ReactElement {
	return <Drawer icon="info" name="No permission to view" type="" id={id} link={link} onClose={onClose}><Notice>Your NiFi user may not view this component, so NiFi only tells where it is.</Notice></Drawer>;
}

interface DrawerProps {
	readonly icon: IconName;
	readonly name: string;
	readonly type: string;
	readonly id: string;
	readonly status?: RunStatus;
	readonly link: string;
	readonly onClose: () => void;
	readonly children: ReactNode;
}

function Drawer({ icon, name, type, id, status, link, onClose, children }: DrawerProps): ReactElement {
	const ref = useRef<HTMLElement>(null);
	// Whoever chose the component with the keyboard goes on reading here. So does whoever followed
	// a link inside the drawer, because that link has just disappeared and took the focus along.
	useEffect(() => {
		const focused = document.activeElement;
		const isLost = (focused === null || focused === document.body) && navigator.userActivation?.hasBeenActive;
		if (isLost || focused?.matches('.canvas [data-id]:focus-visible')) ref.current?.focus({ preventScroll: true });
	}, [id]);
	return (
		<aside ref={ref} className="drawer" tabIndex={-1} aria-label={`Details of ${name}`}>
			<header className="drawer-head">
				<Icon name={icon} size={26} />
				<div>
					<h2>{name}</h2>
					<p className="muted">{type}{status && <RunStatusLabel status={status} />}</p>
				</div>
				<button type="button" className="icon-button" aria-label="Close the details" onClick={onClose}><Icon name="close" /></button>
			</header>
			<div className="drawer-body">{children}</div>
			<footer className="drawer-foot">
				<a className="button small" href={link} target="_blank" rel="noreferrer">Open in NiFi<Icon name="external" size={12} /></a>
				<span className="mono muted">{id}</span>
			</footer>
		</aside>
	);
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }): ReactElement {
	return <section className="drawer-section"><h3>{title}</h3>{children}</section>;
}

function Facts({ facts }: { readonly facts: ReadonlyArray<readonly [string, string]> }): ReactElement {
	return <dl className="facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function Findings({ findings = [], isNamed = false }: { readonly findings?: readonly Finding[] | undefined; readonly isNamed?: boolean }): ReactElement | null {
	if (findings.length === 0) return null;
	return (
		<ul className="drawer-findings">
			{findings.map(finding => (
				<li key={finding.id} className={finding.severity}>
					<SeverityLabel severity={finding.severity} />
					<strong>{finding.title}</strong>
					<p>{finding.detail}</p>
					{!isNamed && <p><em>Try:</em> {finding.advice}</p>}
				</li>
			))}
		</ul>
	);
}

/** NiFi's own validation errors are newer than the finding that says the same. */
const withoutRepeats = (findings: readonly Finding[] | undefined, errors: readonly string[]): readonly Finding[] | undefined =>
	(errors.length > 0 ? findings?.filter(finding => finding.kind !== 'invalid') : findings);

function Problems({ errors }: { readonly errors: readonly string[] }): ReactElement | null {
	if (errors.length === 0) return null;
	return <Notice tone="warning"><strong>NiFi cannot run this yet</strong><ul className="plain-list">{errors.map(error => <li key={error}>{error}</li>)}</ul></Notice>;
}

function Bulletins({ bulletins }: { readonly bulletins: readonly Bulletin[] }): ReactElement | null {
	if (bulletins.length === 0) return null;
	return (
		<Section title="Messages">
			<ul className="bulletins">{bulletins.map((b, i) => <li key={`${b.time}-${i}`}><span className={`bulletin-level ${b.level.toLowerCase()}`}>{b.level}</span><span className="muted">{b.time}{b.nodeAddress && ` on ${b.nodeAddress}`}</span><p>{b.message}</p></li>)}</ul>
		</Section>
	);
}

function Neighbours({ flow, id, onSelect }: { readonly flow: GroupFlow; readonly id: string; readonly onSelect: (id: string) => void }): ReactElement | null {
	const related = flow.connections.filter(c => c.source.id === id || c.destination.id === id);
	if (related.length === 0) return null;
	return (
		<Section title="Connections">
			<ul className="neighbours">
				{related.map(c => {
					const isOut = c.source.id === id;
					const other = isOut ? c.destination : c.source;
					return (
						<li key={c.id}>
							<span className="muted">{isOut ? 'To' : 'From'}</span>
							<ComponentLink flow={flow} id={other.id} groupId={other.groupId} name={other.name} onSelect={onSelect} />
							<button type="button" className="link-button neighbour-queue" onClick={() => onSelect(c.id)}>{count(c.queuedCount)} queued</button>
						</li>
					);
				})}
			</ul>
		</Section>
	);
}

interface ComponentLinkProps { readonly flow: GroupFlow; readonly id: string; readonly groupId: string; readonly name: string; readonly onSelect: (id: string) => void }

/** A port inside a group, also a remote one, is not on this canvas, so the link goes to the group. */
function ComponentLink({ flow, id, groupId, name, onSelect }: ComponentLinkProps): ReactElement {
	const group = [...flow.groups, ...flow.remoteGroups].find(candidate => candidate.id === groupId);
	const text = group ? `${group.name} / ${name}` : name;
	const target = linkTarget(flow, { id, groupId });
	return target === null ? <span>{text}</span> : <button type="button" className="link-button" onClick={() => onSelect(target)}>{text}</button>;
}
