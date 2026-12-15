import { useCallback, useEffect, useRef, useState } from 'react';
import { reuse } from './reuse.js';

export interface Resource<T> {
	/** The last answer. It stays while a newer one loads, so the page does not jump. */
	readonly data: T | null;
	/** When `data` arrived, to tell how old it is after an error. */
	readonly updatedAt: number | null;
	readonly error: Error | null;
	readonly isLoading: boolean;
	readonly reload: () => void;
}

interface State<T> extends Omit<Resource<T>, 'reload'> { readonly key: string | null }

export interface Refresh {
	readonly everyMs: number;
	/** Without it a hidden tab does not ask. */
	readonly everyMsWhenHidden?: number;
}

const startOf = <T>(key: string | null): State<T> => ({ key, data: null, updatedAt: null, error: null, isLoading: key !== null });

/**
 * Loads something and, with `refresh`, keeps it fresh. A change of `key` starts over; `null` loads
 * nothing. The next request waits for the previous one. `isRepeat` tells `load` that a timer asks.
 */
export function useResource<T>(
	key: string | null, load: (signal: AbortSignal, isRepeat: boolean) => Promise<T>, refresh?: Refresh
): Resource<T> {
	const [state, setState] = useState<State<T>>(startOf(key));
	const [round, setRound] = useState(0);
	const loadLatest = useRef(load);
	useEffect(() => {
		loadLatest.current = load;
	});
	const { everyMs, everyMsWhenHidden } = refresh ?? {};

	useEffect(() => {
		if (key === null) {
			setState(startOf<T>(key));
			return;
		}
		const controller = new AbortController();
		const { signal } = controller;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let isBetweenRounds = false;

		const run = async (isRepeat = false): Promise<void> => {
			isBetweenRounds = false;
			clearTimeout(timer);
			setState(previous => (previous.key === key ? { ...previous, isLoading: true } : startOf(key)));
			try {
				const data = await loadLatest.current(signal, isRepeat);
				if (!signal.aborted) setState(previous => ({ key, data: reuse(previous.data, data), updatedAt: Date.now(), error: null, isLoading: false }));
			} catch (error) {
				if (signal.aborted) return;
				const failure = error instanceof Error ? error : new Error(String(error));
				setState(previous => ({ ...previous, error: failure, isLoading: false }));
			}
			if (everyMs === undefined || signal.aborted) return;
			isBetweenRounds = true;
			timer = setTimeout(() => {
				if (!document.hidden || everyMsWhenHidden !== undefined) void run(true);
			}, document.hidden ? everyMsWhenHidden ?? everyMs : everyMs);
		};
		// Coming back to the tab should not show numbers from an hour ago.
		document.addEventListener('visibilitychange', () => {
			if (!document.hidden && isBetweenRounds) void run();
		}, { signal });

		void run();
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [key, everyMs, everyMsWhenHidden, round]);

	const reload = useCallback(() => setRound(current => current + 1), []);
	return { ...(state.key === key ? state : startOf<T>(key)), reload };
}
