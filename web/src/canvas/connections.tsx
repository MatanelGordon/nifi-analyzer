import { memo, type ReactElement } from 'react';
import { bytes, count } from '../format.js';
import type { Connection, Finding } from '../types.js';
import { isInsideGroup, pathOf, routesOf, type Box } from './geometry.js';

const WARNING_PERCENT = 60;
const FULL_PERCENT = 85;

const queueLevel = (percent: number): string => (percent >= FULL_PERCENT ? 'full' : percent >= WARNING_PERCENT ? 'filling' : '');

interface LayerProps {
	readonly connections: readonly Connection[];
	readonly boxes: ReadonlyMap<string, Box>;
	readonly selected: string | null;
	readonly highlighted: ReadonlyMap<string, readonly Finding[]>;
	readonly onSelect: (id: string) => void;
}

/** Lines go behind the cards and labels above them, like in NiFi. */
export const ConnectionLines = memo(function ConnectionLines({ connections, boxes, selected, onSelect }: LayerProps): ReactElement {
	return (
		<svg className="lines" width="1" height="1" aria-hidden="true">
			<defs>
				{['normal', 'full', 'selected'].map(kind => (
					<marker key={kind} id={`arrow-${kind}`} className={`arrow ${kind}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="13" markerHeight="13" markerUnits="userSpaceOnUse" orient="auto">
						<path d="M0 0 10 5 0 10z" />
					</marker>
				))}
			</defs>
			{routesOf(connections, boxes).map(({ connection, route }) => {
				const isSelected = connection.id === selected;
				const level = queueLevel(connection.percentUsed);
				const marker = isSelected ? 'selected' : level === 'full' ? 'full' : 'normal';
				return (
					<g key={connection.id} className={`line ${level} ${isSelected ? 'selected' : ''}`} onClick={event => {
						event.stopPropagation();
						onSelect(connection.id);
					}}>
						<path className="line-target" d={pathOf(route.points)} />
						<path className="line-path" d={pathOf(route.points)} markerEnd={`url(#arrow-${marker})`} />
					</g>
				);
			})}
		</svg>
	);
});

export const ConnectionLabels = memo(function ConnectionLabels({ connections, boxes, selected, highlighted, onSelect }: LayerProps): ReactElement {
	return (
		<>
			{routesOf(connections, boxes).map(({ connection: c, route }) => {
				const name = c.name || c.relationships.join(', ');
				return (
					<button
						key={c.id} type="button" data-id={c.id}
						className={`queue ${queueLevel(c.percentUsed)} ${c.id === selected ? 'selected' : ''} ${highlighted.has(c.id) ? 'highlighted' : ''}`}
						style={{ transform: `translate(${route.label.x}px, ${route.label.y}px) translate(-50%, -50%)` }}
						aria-label={`Connection from ${c.source.name} to ${c.destination.name}, ${c.queuedCount} queued`} aria-pressed={c.id === selected}
						onClick={event => {
							event.stopPropagation();
							onSelect(c.id);
						}}
					>
						{isInsideGroup(c, 'source') && <QueueLine label="From" value={c.source.name} />}
						{isInsideGroup(c, 'destination') && <QueueLine label="To" value={c.destination.name} />}
						{name && <QueueLine label="Name" value={name} />}
						<span className="queue-line queued"><span>Queued</span><strong>{count(c.queuedCount)}</strong> ({bytes(c.queuedBytes)})</span>
						<span className="queue-bars">
							<QueueBar title="FlowFiles against the limit" percent={c.percentUsedCount} />
							<QueueBar title="Size against the limit" percent={c.percentUsedBytes} />
						</span>
					</button>
				);
			})}
		</>
	);
});

function QueueLine({ label, value }: { readonly label: string; readonly value: string }): ReactElement {
	return <span className="queue-line" title={value}><span>{label}</span><em>{value}</em></span>;
}

function QueueBar({ title, percent }: { readonly title: string; readonly percent: number }): ReactElement {
	return <span className="queue-bar" title={`${title}: ${percent}%`}><span className={queueLevel(percent)} style={{ width: `${Math.min(100, percent)}%` }} /></span>;
}
