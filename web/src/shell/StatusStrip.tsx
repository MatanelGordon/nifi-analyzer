import type { ReactElement } from 'react';
import { api } from '../api.js';
import { bytes, clockWithSeconds, count } from '../format.js';
import { useResource } from '../hooks/use-resource.js';
import { Icon, type IconName } from '../icons.js';
import { SearchBox } from './SearchBox.js';

const STATUS = { everyMs: 10_000 };

/** The same counters, in the same order, as the strip under NiFi's own toolbar. */
export function StatusStrip(): ReactElement {
	const { data, error, isLoading, updatedAt, reload } = useResource('status', (signal, isRepeat) => api.status(signal, isRepeat), STATUS);
	const flow = data?.flow;
	const cluster = data?.cluster;
	const isMissingNodes = cluster !== undefined && cluster.connectedNodes < cluster.totalNodes;
	return (
		<section className="strip" aria-label="Flow status">
			<ul className={`strip-counters ${error ? 'stale' : ''}`}>
				{cluster?.clustered && (
					<Counter icon="nodes" label="Connected nodes" value={`${cluster.connectedNodes} / ${cluster.totalNodes}`} tone={isMissingNodes ? 'critical' : undefined} />
				)}
				<Counter icon="threads" label="Active threads" value={flow && count(flow.activeThreads)} />
				<Counter icon="queue" label="Queued FlowFiles and size" value={flow && `${count(flow.queuedCount)} / ${bytes(flow.queuedBytes)}`} />
				<Counter icon="running" label="Running" value={flow && count(flow.running)} tone="running" isZero={flow?.running === 0} />
				<Counter icon="stopped" label="Stopped" value={flow && count(flow.stopped)} tone="stopped" isZero={flow?.stopped === 0} />
				<Counter icon="invalid" label="Invalid" value={flow && count(flow.invalid)} tone="invalid" isZero={flow?.invalid === 0} />
				<Counter icon="disabled" label="Disabled" value={flow && count(flow.disabled)} tone="disabled" isZero={flow?.disabled === 0} />
			</ul>
			<div className="strip-refresh">
				{error && <span className="strip-error" title={error.message} role="status"><Icon name="critical" size={14} /><span>{error.message}</span></span>}
				{updatedAt !== null && <span className="muted">{error && 'Numbers from '}{clockWithSeconds(updatedAt)}</span>}
				{!data && !error && <span className="muted">Connecting</span>}
				<button type="button" className="icon-button strip-button" onClick={reload} aria-label="Refresh the counters" title="Refresh">
					<Icon name="refresh" size={15} className={isLoading && !data ? 'spin' : ''} />
				</button>
			</div>
			<SearchBox />
		</section>
	);
}

interface CounterProps {
	readonly icon: IconName;
	readonly label: string;
	readonly value: string | undefined;
	readonly tone?: string | undefined;
	readonly isZero?: boolean;
}

function Counter({ icon, label, value, tone = '', isZero = false }: CounterProps): ReactElement {
	return (
		<li className={`counter ${isZero ? 'zero' : tone}`} title={label}>
			<Icon name={icon} size={15} label={label} />
			<span>{value ?? '–'}</span>
		</li>
	);
}
