import { memo, type ReactElement, type ReactNode } from 'react';
import { SeverityIcon, severityText, STATUS_ICONS } from '../components/status.js';
import { bytes, count, duration, percent, plural } from '../format.js';
import { Icon, type IconName } from '../icons.js';
import type { Finding, Point, Port, ProcessGroup, Processor, RemoteGroup } from '../types.js';
import { SIZES, type Size } from './geometry.js';
import { worstOf } from './insights.js';
import { versionState } from './version.js';

interface CardEvents {
	readonly onSelect: (id: string) => void;
	readonly onOpen: (id: string) => void;
}
interface FrameProps extends Pick<CardEvents, 'onSelect'> {
	readonly id: string;
	readonly kind: string;
	readonly label: string;
	readonly position: Point;
	readonly size: Size;
	readonly isSelected: boolean;
	readonly isReadable: boolean;
	readonly findings: readonly Finding[];
	readonly onOpen?: ((id: string) => void) | undefined;
	readonly children: ReactNode;
}

const NONE: readonly Finding[] = [];

function Frame({ id, kind, label, position, size, isSelected, isReadable, findings, onSelect, onOpen, children }: FrameProps): ReactElement {
	const worst = worstOf(findings);
	const problems = worst && `, ${plural(findings.length, 'finding')}, the worst is ${severityText(worst)}`;
	return (
		<button
			type="button" data-id={id}
			className={`card ${kind} ${isSelected ? 'selected' : ''} ${isReadable ? '' : 'unreadable'} ${worst ? `has-${worst}` : ''}`}
			style={{ transform: `translate(${position.x}px, ${position.y}px)`, width: size.width, height: size.height }}
			aria-label={`${label}${problems ?? ''}`} aria-pressed={isSelected}
			onClick={event => {
				event.stopPropagation();
				onSelect(id);
			}}
			onDoubleClick={onOpen && (() => onOpen(id))}
		>
			{children}
			{worst && (
				<span className={`card-badge ${worst}`} title={findings.map(finding => finding.title).join('\n')}>
					<SeverityIcon severity={worst} />{findings.length}
				</span>
			)}
		</button>
	);
}

/** `isNow` marks what is true at this moment. Everything else is a total of the last five minutes. */
function Stat({ label, isNow = false, children }: { readonly label: string; readonly isNow?: boolean; readonly children: ReactNode }): ReactElement {
	return <span className="stat"><span className="stat-label">{label}</span><span className="stat-value">{children}</span>{!isNow && <span className="stat-window">5 min</span>}</span>;
}

const amount = (files: number, size: number): string => `${count(files)} (${bytes(size)})`;

interface ProcessorCardProps extends CardEvents {
	readonly processor: Processor;
	readonly isSelected: boolean;
	readonly findings: readonly Finding[] | undefined;
	readonly load: number | undefined;
}

export const ProcessorCard = memo(function ProcessorCard({ processor: p, isSelected, findings = NONE, load, onSelect }: ProcessorCardProps): ReactElement {
	const t = p.throughput;
	return (
		<Frame
			id={p.id} kind="processor" position={p.position} size={SIZES.processor} isSelected={isSelected} isReadable={p.readable}
			findings={findings} onSelect={onSelect} label={p.readable ? `${p.name}, ${p.type}, ${p.status}` : 'A processor you may not view'}
		>
			<span className="card-head">
				<span className={`card-status ${p.status.toLowerCase()}`}><Icon name={STATUS_ICONS[p.status]} size={16} /></span>
				<span className="card-names">
					<span className="card-name">{p.readable ? p.name : 'No permission to view'}</span>
					<span className="card-type">{p.type}</span>
				</span>
				{t.activeThreads > 0 && <span className="card-threads" title="Active threads"><Icon name="threads" size={11} />{t.activeThreads}</span>}
			</span>
			<span className="card-stats">
				<Stat label="In">{amount(t.inCount, t.inBytes)}</Stat>
				<Stat label="Read/Write">{bytes(t.readBytes)} / {bytes(t.writtenBytes)}</Stat>
				<Stat label="Out">{amount(t.outCount, t.outBytes)}</Stat>
				<Stat label="Tasks/Time">{count(t.taskCount)} / {duration(t.taskNanos / 1e6)}</Stat>
			</span>
			{load !== undefined && load > 0 && <LoadBar load={load} />}
		</Frame>
	);
});

const HIGH_LOAD = 0.8;
const MEDIUM_LOAD = 0.5;

/** How much of the time it could work, the processor did work, over the last hour of the analysis. */
function LoadBar({ load }: { readonly load: number }): ReactElement {
	const level = load >= HIGH_LOAD ? 'high' : load >= MEDIUM_LOAD ? 'medium' : 'low';
	return (
		<span className="load" title={`Busy ${percent(load)} of the time in the latest analysis`}>
			<span className={`load-fill ${level}`} style={{ width: `${Math.min(100, load * 100)}%` }} />
		</span>
	);
}

interface GroupCardProps extends CardEvents {
	readonly group: ProcessGroup;
	readonly isSelected: boolean;
	readonly findings: readonly Finding[] | undefined;
}

export const GroupCard = memo(function GroupCard({ group: g, isSelected, findings = NONE, onSelect, onOpen }: GroupCardProps): ReactElement {
	const t = g.throughput;
	const version = g.version && versionState(g.version);
	return (
		<Frame
			id={g.id} kind="group" position={g.position} size={SIZES.group} isSelected={isSelected} isReadable={g.readable} findings={findings}
			onSelect={onSelect} onOpen={onOpen} label={`Process group ${g.name}, ${g.running} running, ${g.stopped} stopped, ${g.invalid} invalid${g.version && version ? `, version ${g.version.version}, ${version.text}` : ''}`}
		>
			<span className="group-head">
				{g.version && version && <span className={`group-version ${g.version.state.toLowerCase()}`} title={`${g.version.flowName}, version ${g.version.version}, ${version.text}`}><Icon name={version.icon} size={15} /></span>}
				<span className="card-name">{g.readable ? g.name : 'No permission to view'}</span>
			</span>
			<span className="group-counts">
				<GroupCount icon="running" label="Running" value={g.running} />
				<GroupCount icon="stopped" label="Stopped" value={g.stopped} />
				<GroupCount icon="invalid" label="Invalid" value={g.invalid} />
				<GroupCount icon="disabled" label="Disabled" value={g.disabled} />
				{t.activeThreads > 0 && <span className="card-threads" title="Active threads"><Icon name="threads" size={11} />{t.activeThreads}</span>}
			</span>
			<span className="card-stats">
				<Stat label="Queued" isNow>{amount(g.queuedCount, g.queuedBytes)}</Stat>
				<Stat label="In">{amount(t.inCount, t.inBytes)} → {g.inputPorts}</Stat>
				<Stat label="Read/Write">{bytes(t.readBytes)} / {bytes(t.writtenBytes)}</Stat>
				<Stat label="Out">{g.outputPorts} → {amount(t.outCount, t.outBytes)}</Stat>
			</span>
			<span className="group-foot">{g.version ? `${g.version.flowName}, version ${g.version.version}` : g.comments}</span>
		</Frame>
	);
});

function GroupCount({ icon, label, value }: { readonly icon: IconName; readonly label: string; readonly value: number }): ReactElement {
	return <span className={`group-count ${value === 0 ? 'zero' : icon}`} title={label}><Icon name={icon} size={13} />{count(value)}</span>;
}

interface PortCardProps extends CardEvents { readonly port: Port; readonly isSelected: boolean; readonly findings: readonly Finding[] | undefined }

export const PortCard = memo(function PortCard({ port, isSelected, findings = NONE, onSelect }: PortCardProps): ReactElement {
	const isInput = port.kind === 'INPUT_PORT';
	return (
		<Frame
			id={port.id} kind="port" position={port.position} size={SIZES.port} isSelected={isSelected} isReadable={port.readable}
			findings={findings} onSelect={onSelect} label={`${isInput ? 'Input' : 'Output'} port ${port.name}, ${port.status}`}
		>
			<span className="port-icon"><Icon name={isInput ? 'inputPort' : 'outputPort'} size={26} /></span>
			<span className="card-name">{port.readable ? port.name : 'No permission to view'}</span>
			<span className={`card-status ${port.status.toLowerCase()}`}><Icon name={STATUS_ICONS[port.status]} size={13} /></span>
		</Frame>
	);
});

export const RemoteCard = memo(function RemoteCard({ remote, isSelected, onSelect }: { readonly remote: RemoteGroup; readonly isSelected: boolean } & Pick<CardEvents, 'onSelect'>): ReactElement {
	return (
		<Frame
			id={remote.id} kind="group remote" position={remote.position} size={SIZES.group} isSelected={isSelected} isReadable={remote.readable}
			findings={NONE} onSelect={onSelect} label={`Remote process group ${remote.name}`}
		>
			<span className="group-head"><Icon name="remote" size={15} /><span className="card-name">{remote.name}</span></span>
			<span className="group-counts"><span className="cell-sub">{remote.transmitting ? 'Transmitting' : 'Not transmitting'}</span></span>
			<span className="remote-address">{remote.targetUri}</span>
		</Frame>
	);
});

export function FunnelCard({ id, position, isSelected, onSelect }: { readonly id: string; readonly position: Point; readonly isSelected: boolean } & Pick<CardEvents, 'onSelect'>): ReactElement {
	return (
		<Frame id={id} kind="funnel" position={position} size={SIZES.funnel} isSelected={isSelected} isReadable findings={NONE} onSelect={onSelect} label="Funnel">
			<Icon name="funnel" size={24} />
		</Frame>
	);
}
