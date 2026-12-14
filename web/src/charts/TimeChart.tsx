import { useId, useState, type KeyboardEvent, type ReactElement } from 'react';
import { dateTime, timesBetween } from '../format.js';
import { nearestIndex, thin, ticksFor } from './scale.js';

/** Null means that there was nothing to measure, which is not the same as zero. */
export interface Series<T> { readonly name: string; readonly value: (point: T) => number | null }

interface TimeChartProps<T extends { readonly timestamp: number }> {
	readonly title: string;
	readonly points: readonly T[];
	/** At most two, told apart by colour and by the legend. */
	readonly series: ReadonlyArray<Series<T>>;
	readonly format: (value: number) => string;
	readonly ticks?: (max: number) => readonly number[];
}

const SIZE = { width: 372, height: 128 };
const EDGE = { top: 8, right: 10, bottom: 20, left: 54 };
const PLOT = { width: SIZE.width - EDGE.left - EDGE.right, height: SIZE.height - EDGE.top - EDGE.bottom };
const MAX_POINTS = 160;
const KEY_STEPS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };

export function TimeChart<T extends { readonly timestamp: number }>({ title, points, series, format, ticks: ticksOf = ticksFor }: TimeChartProps<T>): ReactElement {
	const titleId = useId();
	const [active, setActive] = useState<number | null>(null);
	const shown = thin(points, MAX_POINTS, point => Math.max(...series.map(s => s.value(point) ?? 0)));
	const first = shown[0];
	const last = shown.at(-1);
	if (!first || !last || shown.length < 2) return <p className="muted chart-empty">{title}: not enough history yet.</p>;

	const time = timesBetween(first.timestamp, last.timestamp);
	const ticks = ticksOf(Math.max(...shown.flatMap(point => series.map(s => s.value(point) ?? 0))));
	const top = ticks.at(-1) || 1;
	const x = (time: number): number => EDGE.left + ((time - first.timestamp) / (last.timestamp - first.timestamp)) * PLOT.width;
	const y = (value: number): number => EDGE.top + PLOT.height * (1 - value / top);
	const xs = shown.map(point => x(point.timestamp));
	const line = (s: Series<T>): string => shown.map((point, i) => {
		const value = s.value(point);
		if (value === null) return '';
		const before = shown[i - 1];
		const isStart = before === undefined || s.value(before) === null;
		return `${isStart ? 'M' : 'L'}${xs[i]?.toFixed(1)} ${y(value).toFixed(1)}`;
	}).join('');
	const read = (s: Series<T>, point: T): string => {
		const value = s.value(point);
		return value === null ? 'Nothing ran' : format(value);
	};
	const current = active === null ? null : shown[Math.min(active, shown.length - 1)] ?? null;

	const onKeyDown = (event: KeyboardEvent): void => {
		const step = KEY_STEPS[event.key];
		if (!step) return;
		event.preventDefault();
		setActive(index => Math.min(shown.length - 1, Math.max(0, (index ?? shown.length - 1) + step)));
	};

	return (
		<figure className="chart" aria-labelledby={titleId}>
			<figcaption className="chart-head">
				<span id={titleId} className="chart-title">{title}</span>
				{series.length > 1 && series.map((s, i) => <span key={s.name} className="chart-key"><i className={`key-${i + 1}`} />{s.name}</span>)}
			</figcaption>
			<div className="chart-plot">
				<svg
					viewBox={`0 0 ${SIZE.width} ${SIZE.height}`} role="img" tabIndex={0}
					aria-label={`${title} from ${dateTime(first.timestamp)} to ${dateTime(last.timestamp)}. Use the arrow keys to read the values.`}
					onKeyDown={onKeyDown} onFocus={() => setActive(index => index ?? shown.length - 1)} onBlur={() => setActive(null)}
					onPointerLeave={() => setActive(null)}
					onPointerMove={event => {
						const area = event.currentTarget.getBoundingClientRect();
						setActive(nearestIndex(xs, ((event.clientX - area.left) / area.width) * SIZE.width));
					}}
				>
					{ticks.map(tick => (
						<g key={tick}>
							<line className="chart-grid" x1={EDGE.left} x2={SIZE.width - EDGE.right} y1={y(tick)} y2={y(tick)} />
							<text className="chart-tick" x={EDGE.left - 6} y={y(tick)} dy="0.32em" textAnchor="end">{format(tick)}</text>
						</g>
					))}
					<text className="chart-tick" x={EDGE.left} y={SIZE.height - 5}>{time(first.timestamp)}</text>
					<text className="chart-tick" x={SIZE.width - EDGE.right} y={SIZE.height - 5} textAnchor="end">{time(last.timestamp)}</text>
					{series.map((s, i) => <path key={s.name} className={`chart-line line-${i + 1}`} d={line(s)} />)}
					{current && (
						<g>
							<line className="chart-cursor" x1={x(current.timestamp)} x2={x(current.timestamp)} y1={EDGE.top} y2={EDGE.top + PLOT.height} />
							{series.map((s, i) => {
								const value = s.value(current);
								return value !== null && <circle key={s.name} className={`chart-dot dot-${i + 1}`} cx={x(current.timestamp)} cy={y(value)} r="4" />;
							})}
						</g>
					)}
				</svg>
				{current && (
					<div className={`chart-tip ${x(current.timestamp) > SIZE.width / 2 ? 'left' : ''}`} style={{ left: `${(x(current.timestamp) / SIZE.width) * 100}%` }} role="status">
						<span className="muted">{time(current.timestamp)}</span>
						{series.map((s, i) => <span key={s.name} className="chart-tip-row"><i className={`key-${i + 1}`} /><strong>{read(s, current)}</strong> {series.length > 1 && s.name}</span>)}
					</div>
				)}
			</div>
		</figure>
	);
}
