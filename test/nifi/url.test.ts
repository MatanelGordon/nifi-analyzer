import { describe, expect, it } from 'vitest';
import { NiFiError } from '../../src/nifi/errors.js';
import { normalizeNiFiUrl } from '../../src/nifi/url.js';

describe('an address pasted from the browser', () => {
	it.each([
		['https://nifi.example:8443', 'https://nifi.example:8443'],
		['https://nifi.example:8443/', 'https://nifi.example:8443'],
		['https://nifi.example:8443/nifi', 'https://nifi.example:8443'],
		['https://nifi.example:8443/nifi/', 'https://nifi.example:8443'],
		['https://nifi.example:8443/nifi-api', 'https://nifi.example:8443'],
		['https://nifi.example:8443/nifi/?processGroupId=abc&componentIds=', 'https://nifi.example:8443'],
		['https://nifi.example:8443/nifi/#/process-groups/abc/Processor/def', 'https://nifi.example:8443'],
		['https://nifi.example:8443/nifi/login', 'https://nifi.example:8443'],
		['HTTPS://NiFi.Example:8443/NiFi/', 'https://nifi.example:8443'],
		['  https://nifi.example:8443/nifi  ', 'https://nifi.example:8443'],
	])('%s becomes the base address', (pasted, expected) => {
		expect(normalizeNiFiUrl(pasted)).toBe(expected);
	});

	it('keeps the path a proxy puts in front of NiFi', () => {
		expect(normalizeNiFiUrl('https://proxy.example/team-a/nifi/#/process-groups/abc')).toBe('https://proxy.example/team-a');
		expect(normalizeNiFiUrl('https://proxy.example/team-a/')).toBe('https://proxy.example/team-a');
	});

	it('keeps a proxy path that is called “nifi” too', () => {
		expect(normalizeNiFiUrl('https://proxy.example/nifi/nifi/')).toBe('https://proxy.example/nifi');
	});

	it('does not mistake a path that only starts with “nifi” for NiFi itself', () => {
		expect(normalizeNiFiUrl('https://proxy.example/nifi-production/nifi/')).toBe('https://proxy.example/nifi-production');
	});

	it('assumes https when no scheme is given, and keeps http when it is', () => {
		expect(normalizeNiFiUrl('nifi.example:8443')).toBe('https://nifi.example:8443');
		expect(normalizeNiFiUrl('http://localhost:8080/nifi')).toBe('http://localhost:8080');
	});

	it.each([
		['', 'Enter the address'],
		['   ', 'Enter the address'],
		['https://', 'not a valid address'],
		['http://exa mple', 'not a valid address'],
		['ftp://nifi.example', 'must start with https:// or http://'],
		['file:///etc/passwd', 'must start with https:// or http://'],
	])('explains what is wrong with “%s”', (pasted, message) => {
		expect(() => normalizeNiFiUrl(pasted)).toThrow(expect.objectContaining({ kind: 'bad-request', message: expect.stringContaining(message) }));
		expect(() => normalizeNiFiUrl(pasted)).toThrow(NiFiError);
	});
});
