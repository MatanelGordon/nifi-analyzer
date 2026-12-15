import type { ReactElement } from 'react';
import { bytes, count, dateTime, duration } from '../format.js';
import type { StatusPoint } from '../types.js';
import { durationTicksFor } from './scale.js';
import { TimeChart } from './TimeChart.js';

const TABLE_POINTS = 24;

/** One chart per unit. Two scales in one chart make unrelated lines look related. */
export function HistoryCharts({ points }: { readonly points: readonly StatusPoint[] }): ReactElement {
	if (points.length < 2) return <p className="muted">NiFi has no history for this processor yet. NiFi adds a point every minute while it runs.</p>;
	return (
		<div className="charts">
			<TimeChart title="FlowFiles per 5 minutes" points={points} format={count} series={[
				{ name: 'In', value: point => point.inputCount },
				{ name: 'Out', value: point => point.outputCount },
			]} />
			<TimeChart title="Average time of one task" points={points} format={duration} ticks={durationTicksFor} series={[
				{ name: 'Task time', value: point => (point.taskCount > 0 ? point.averageTaskNanos / 1e6 : null) },
			]} />
			<TimeChart title="Average age of a FlowFile" points={points} format={duration} ticks={durationTicksFor} series={[
				{ name: 'Age', value: point => (point.averageLineageMs > 0 ? point.averageLineageMs : null) },
			]} />
			<details className="chart-data">
				<summary>Latest values as a table</summary>
				<div className="table-scroll">
					<table className="table">
						<thead><tr><th scope="col">Time</th><th scope="col" className="number">In</th><th scope="col" className="number">Out</th><th scope="col" className="number">Tasks</th><th scope="col" className="number">Task time</th><th scope="col" className="number">Written</th></tr></thead>
						<tbody>
							{points.slice(-TABLE_POINTS).toReversed().map(point => (
								<tr key={point.timestamp}>
									<td>{dateTime(point.timestamp)}</td><td className="number">{count(point.inputCount)}</td><td className="number">{count(point.outputCount)}</td>
									<td className="number">{count(point.taskCount)}</td><td className="number">{duration(point.averageTaskNanos / 1e6)}</td><td className="number">{bytes(point.bytesWritten)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</details>
		</div>
	);
}
