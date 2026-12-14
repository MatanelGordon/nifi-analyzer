/** Round axis steps: 0, 20, 40 rather than 0, 17.3, 34.6. */
export function ticksFor(max: number, wanted = 3): readonly number[] {
	if (!(max > 0)) return [0];
	const rough = max / wanted;
	const power = 10 ** Math.floor(Math.log10(rough));
	const step = ([1, 2, 5, 10].find(factor => factor * power >= rough) ?? 10) * power;
	return Array.from({ length: Math.ceil(max / step) + 1 }, (_, index) => Number((index * step).toPrecision(12)));
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TIME_STEPS = [
	SECOND, 2 * SECOND, 5 * SECOND, 10 * SECOND, 15 * SECOND, 30 * SECOND, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE,
	HOUR, 2 * HOUR, 6 * HOUR, 12 * HOUR, DAY,
];

/** Round for a clock: 5 min, 10 min, 15 min. Multiples of ten make no sense above a second. */
export function durationTicksFor(maxMs: number, wanted = 3): readonly number[] {
	const step = TIME_STEPS.find(candidate => candidate >= maxMs / wanted);
	if (maxMs < SECOND) return ticksFor(maxMs, wanted);
	if (step === undefined) return ticksFor(maxMs / DAY, wanted).map(days => days * DAY);
	return Array.from({ length: Math.ceil(maxMs / step) + 1 }, (_, index) => index * step);
}

/** Fewer points than pixels, keeping the peaks, because a peak is what the reader looks for. */
export function thin<T>(points: readonly T[], limit: number, weight: (point: T) => number): readonly T[] {
	if (points.length <= limit) return points;
	const size = points.length / limit;
	return Array.from({ length: limit }, (_, index) => {
		const bucket = points.slice(Math.floor(index * size), Math.max(Math.floor(index * size) + 1, Math.floor((index + 1) * size)));
		return bucket.reduce((best, point) => (weight(point) > weight(best) ? point : best));
	});
}

export function nearestIndex(values: readonly number[], target: number): number {
	let best = 0;
	for (let index = 1; index < values.length; index++) {
		if (Math.abs((values[index] ?? 0) - target) < Math.abs((values[best] ?? 0) - target)) best = index;
	}
	return best;
}
