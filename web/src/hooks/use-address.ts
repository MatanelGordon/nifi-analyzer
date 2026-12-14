import { useSyncExternalStore, type MouseEvent } from 'react';

const CHANGED = 'nifi-analyzer:route';

/** Shows another page without loading anything again. `address` is a path, with a query if there is one. */
export function goTo(address: string, { replace = false } = {}): void {
	if (address === location.pathname + location.search) return;
	history[replace ? 'replaceState' : 'pushState'](null, '', address);
	window.dispatchEvent(new Event(CHANGED));
}

export interface Link { readonly href: string; readonly onClick: (event: MouseEvent<HTMLAnchorElement>) => void }

/** Lets a link open in place, while new-tab clicks keep working as usual. */
export function linkToAddress(address: string): Link {
	return {
		href: address,
		onClick: event => {
			if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			goTo(address);
		},
	};
}

export function useAddress(): { readonly pathname: string; readonly search: string } {
	const address = useSyncExternalStore(subscribe, () => location.pathname + location.search);
	const [pathname = '/', search = ''] = address.split(/(?=\?)/, 2);
	return { pathname, search };
}

function subscribe(listener: () => void): () => void {
	window.addEventListener('popstate', listener);
	window.addEventListener(CHANGED, listener);
	return () => {
		window.removeEventListener('popstate', listener);
		window.removeEventListener(CHANGED, listener);
	};
}
