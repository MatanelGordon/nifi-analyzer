import { goTo, linkToAddress, useAddress, type Link } from './use-address.js';

export type Route =
	| { readonly page: 'flow'; readonly groupId: string; readonly selected: string | null }
	| { readonly page: 'analyses'; readonly analysisId: string | null }
	| { readonly page: 'query'; readonly analysisId: string | null };

export function toPath(route: Route): string {
	switch (route.page) {
		case 'flow': {
			const base = route.groupId === 'root' ? '/' : `/flow/${encodeURIComponent(route.groupId)}`;
			return route.selected ? `${base}?select=${encodeURIComponent(route.selected)}` : base;
		}
		case 'analyses': return route.analysisId ? `/analyses/${encodeURIComponent(route.analysisId)}` : '/analyses';
		case 'query': return route.analysisId ? `/query/${encodeURIComponent(route.analysisId)}` : '/query';
	}
}

export function fromLocation(pathname: string, search: string): Route {
	const [page = '', id] = pathname.split('/').filter(Boolean).map(decode);
	switch (page) {
		case 'analyses': return { page, analysisId: id ?? null };
		case 'query': return { page, analysisId: id ?? null };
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

export const navigate = (route: Route, options?: { readonly replace?: boolean }): void => goTo(toPath(route), options);
export const linkTo = (route: Route): Link => linkToAddress(toPath(route));

export function useRoute(): Route {
	const { pathname, search } = useAddress();
	return fromLocation(pathname, search);
}
