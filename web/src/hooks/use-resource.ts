import { useCallback, useEffect, useRef, useState } from 'react';

export interface Resource<T> {
	/** The last answer. It stays while a newer one loads, so the page does not jump. */
	readonly data: T | null;
	readonly error: Error | null;
	readonly isLoading: boolean;
	readonly reload: () => void;
}

interface State<T> { readonly key: string | null; readonly data: T | null; readonly error: Error | null; readonly isLoading: boolean }

/**
 * Loads something and, with `everyMs`, keeps it fresh. A change of `key` starts over; `null` loads
 * nothing. The next request waits for the previous one, and a hidden tab does not poll.
 */
export function useResource<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>, everyMs?: number): Resource<T> {
	const [state, setState] = useState<State<T>>({ key, data: null, error: null, isLoading: key !== null });
	const [round, setRound] = useState(0);
	const loadLatest = useRef(load);
	useEffect(() => {
		loadLatest.current = load;
	});

	useEffect(() => {
		if (key === null) {
			setState({ key, data: null, error: null, isLoading: false });
			return;
		}
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;

		const run = async (): Promise<void> => {
			setState(previous => (previous.key === key ? { ...previous, isLoading: true } : { key, data: null, error: null, isLoading: true }));
			try {
				const data = await loadLatest.current(controller.signal);
				if (!controller.signal.aborted) setState({ key, data, error: null, isLoading: false });
			} catch (error) {
				if (controller.signal.aborted) return;
				const failure = error instanceof Error ? error : new Error(String(error));
				setState(previous => ({ ...previous, error: failure, isLoading: false }));
			}
			if (everyMs !== undefined && !controller.signal.aborted) timer = setTimeout(next, everyMs);
		};
		const next = (): void => {
			if (!document.hidden) return void run();
			document.addEventListener('visibilitychange', () => void run(), { once: true, signal: controller.signal });
		};

		void run();
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [key, everyMs, round]);

	const reload = useCallback(() => setRound(current => current + 1), []);
	const isCurrent = state.key === key;
	return { data: isCurrent ? state.data : null, error: isCurrent ? state.error : null, isLoading: isCurrent ? state.isLoading : key !== null, reload };
}
