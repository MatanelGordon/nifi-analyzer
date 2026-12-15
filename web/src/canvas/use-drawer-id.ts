import { useEffect, useState } from 'react';

const DOUBLE_CLICK_MS = 300;

/**
 * The component whose details are shown. That is the selected one, but a double click opens a
 * group, so its drawer waits a moment instead of sliding in under the second click.
 */
export function useDrawerId(selected: string | null, isGroup: boolean): string | null {
	const [drawerId, setDrawerId] = useState(selected);
	const isOpen = drawerId !== null;
	useEffect(() => {
		if (!isGroup || isOpen) return setDrawerId(selected);
		const timer = setTimeout(() => setDrawerId(selected), DOUBLE_CLICK_MS);
		return () => clearTimeout(timer);
	}, [selected, isGroup, isOpen]);
	return drawerId;
}
