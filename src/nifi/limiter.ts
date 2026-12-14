export type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

/** Runs at most `max` tasks at once and starts the rest in order. */
export function createLimiter(max: number): Limiter {
	const waiting: Array<() => void> = [];
	let active = 0;

	const release = (): void => {
		const next = waiting.shift();
		// A waiter takes over this slot, so `active` only drops when nobody waits.
		if (next) next();
		else active--;
	};

	return async task => {
		if (active >= max) await new Promise<void>(resolve => waiting.push(resolve));
		else active++;
		try {
			return await task();
		} finally {
			release();
		}
	};
}

/** Maps with limited concurrency, keeping order. `worker` decides how to treat failures. */
export async function mapLimit<T, R>(
	items: readonly T[],
	max: number,
	worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	const limit = createLimiter(max);
	return Promise.all(items.map((item, index) => limit(() => worker(item, index))));
}
