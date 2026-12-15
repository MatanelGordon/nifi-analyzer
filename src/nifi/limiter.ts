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

/**
 * Maps with limited concurrency, keeping order. After a failure no further item is started, and
 * the failure is reported once the items that had started are done too.
 */
export async function mapLimit<T, R>(
	items: readonly T[],
	max: number,
	worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	const limit = createLimiter(max);
	let failure: { readonly error: unknown } | null = null;
	const outcomes = await Promise.allSettled(items.map((item, index) => limit(async () => {
		if (failure) throw failure.error;
		try {
			return await worker(item, index);
		} catch (error) {
			failure ??= { error };
			throw error;
		}
	})));
	if (failure) throw (failure as { readonly error: unknown }).error;
	return outcomes.flatMap(outcome => outcome.status === 'fulfilled' ? [outcome.value] : []);
}
