import { useCallback, useState } from 'react';
import { messageOf } from '../request.js';

export interface Action<A extends readonly unknown[]> {
	readonly run: (...args: A) => Promise<void>;
	readonly isRunning: boolean;
	readonly error: string | null;
	readonly clear: () => void;
}

/** Something the user starts with a button: one at a time, with its error kept for display. */
export function useAction<A extends readonly unknown[]>(act: (...args: A) => Promise<void>): Action<A> {
	const [isRunning, setRunning] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const run = async (...args: A): Promise<void> => {
		if (isRunning) return;
		setRunning(true);
		setError(null);
		try {
			await act(...args);
		} catch (failure) {
			setError(messageOf(failure));
		} finally {
			setRunning(false);
		}
	};
	const clear = useCallback(() => setError(null), []);
	return { run, isRunning, error, clear };
}
