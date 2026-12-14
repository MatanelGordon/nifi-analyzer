import { NiFiError } from './errors.js';

/**
 * Accepts whatever people copy from the browser and returns the base URL.
 *
 *   https://host:8443/nifi/?processGroupId=x  ->  https://host:8443
 *   https://proxy/team-a/nifi/#/process-groups ->  https://proxy/team-a
 *   https://proxy/nifi/nifi/                   ->  https://proxy/nifi
 *   host:8443                                  ->  https://host:8443
 */
export function normalizeNiFiUrl(input: string): string {
	const trimmed = input.trim();
	if (!trimmed) throw new NiFiError('bad-request', 'Enter the address of your NiFi.');

	const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
	const url = parse(withScheme, trimmed);
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		throw new NiFiError('bad-request', 'The NiFi address must start with https:// or http://.');
	}

	const contextPath = url.pathname.replace(/^(.*)\/nifi(-api)?(\/.*)?$/i, '$1').replace(/\/+$/, '');
	return `${url.protocol}//${url.host}${contextPath}`;
}

function parse(candidate: string, original: string): URL {
	try {
		return new URL(candidate);
	} catch {
		throw new NiFiError('bad-request', `"${original}" is not a valid address.`);
	}
}
