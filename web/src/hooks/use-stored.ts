import { useCallback, useState } from 'react';

const PREFIX = 'nifi-analyzer.';

/** State that survives a reload. Browsers can refuse storage, and then it simply lasts until the reload. */
export function useStored<T>(name: string, initial: T, isValid: (value: unknown) => value is T): [T, (value: T) => void] {
	const [value, setValue] = useState<T>(() => read(name, initial, isValid));
	const store = useCallback((next: T) => {
		setValue(next);
		try {
			localStorage.setItem(PREFIX + name, JSON.stringify(next));
		} catch {
			// Nothing to do: the choice still applies to this page.
		}
	}, [name]);
	return [value, store];
}

function read<T>(name: string, initial: T, isValid: (value: unknown) => value is T): T {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(PREFIX + name) ?? 'null');
		return isValid(stored) ? stored : initial;
	} catch {
		return initial;
	}
}

export const isText = (value: unknown): value is string => typeof value === 'string';
