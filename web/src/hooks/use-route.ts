import { useSyncExternalStore, type MouseEvent } from 'react';

export type Route =
	| { readonly page: 'flow'; readonly groupId: string; readonly selected: string | null }
	| { readonly page: 'analyses'; readonly analysisId: string | null }
	| { readonly page: 'query'; readonly analysisId: string | null }
	| { readonly page: 'changes' }
	| { readonly page: 'connect' };

export function toPath(route: Route): string {
	switch (route.page) {
		case 'flow': {
			const base = route.groupId === 'root' ? '/' : `/flow/${encodeURIComponent(route.groupId)}`;
			return route.selected ? `${base}?select=${encodeURIComponent(route.selected)}` : base;
		}
		case 'analyses': return route.analysisId ? `/analyses/${encodeURIComponent(route.analysisId)}` : '/analyses';
		case 'query': return route.analysisId ? `/query/${encodeURIComponent(route.analysisId)}` : '/query';
		case 'changes': return '/changes';
		case 'connect': return '/connect-ai';
	}
}

export function fromLocation(pathname: string, search: string): Route {
	const [page = '', id] = pathname.split('/').filter(Boolean).map(decode);
	switch (page) {
		case 'analyses': return { page, analysisId: id ?? null };
		case 'query': return { page, analysisId: id ?? null };
		case 'changes': return { page };
		case 'connect-ai': return { page: 'connect' };
		default: return { page: 'flow', groupId: (page === 'flow' && id) || 'root', selected: new URLSearchParams(search).get('select') };
	}
}

function decode(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

const CHANGED = 'nifi-analyzer:route';

export function navigate(route: Route, { replace = false } = {}): void {
	const path = toPath(route);
	if (path === location.pathname + location.search) return;
	history[replace ? 'replaceState' : 'pushState'](null, '', path);
	window.dispatchEvent(new Event(CHANGED));
}

/** Lets a link open in place, while new-tab clicks keep working as usual. */
export function linkTo(route: Route): { href: string; onClick: (event: MouseEvent<HTMLAnchorElement>) => void } {
	return {
		href: toPath(route),
		onClick: event => {
			if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			navigate(route);
		},
	};
}

export function useRoute(): Route {
	const address = useSyncExternalStore(subscribe, () => location.pathname + location.search);
	const [pathname = '/', search = ''] = address.split(/(?=\?)/, 2);
	return fromLocation(pathname, search);
}

function subscribe(listener: () => void): () => void {
	window.addEventListener('popstate', listener);
	window.addEventListener(CHANGED, listener);
	return () => {
		window.removeEventListener('popstate', listener);
		window.removeEventListener(CHANGED, listener);
	};
}
