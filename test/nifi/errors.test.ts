import { AxiosError } from 'axios';
import { describe, expect, it } from 'vitest';
import { describeError, fromNetworkError, fromResponse, isTransient, looksLikeHtml, NiFiError } from '../../src/nifi/errors.js';
import { REJECTED_HOST_PAGE } from '../support/fake-nifi.js';

const HOST = 'nifi.example:8443';
const network = (code: string, message = 'failed') => fromNetworkError(new AxiosError(message, code), HOST);

describe('connection problems', () => {
	it.each([
		['ERR_CANCELED', 'cancelled', 'Cancelled'],
		['DEPTH_ZERO_SELF_SIGNED_CERT', 'certificate', 'NIFI_CA_FILE'],
		['CERT_HAS_EXPIRED', 'certificate', 'CERT_HAS_EXPIRED'],
		['ECONNABORTED', 'timeout', 'did not answer in time'],
		['ETIMEDOUT', 'timeout', 'did not answer in time'],
		['ENOTFOUND', 'unreachable', 'could not be resolved'],
		['ECONNREFUSED', 'unreachable', 'refused the connection'],
		['EPROTO', 'unreachable', 'Try http://'],
		['ECONNRESET', 'unreachable', 'Could not reach'],
	])('%s is reported as %s', (code, kind, text) => {
		const error = network(code);
		expect(error).toMatchObject({ kind, message: expect.stringContaining(text) });
	});

	it('recognises HTTP on an HTTPS address by the message, whatever the code', () => {
		expect(network('', 'write EPROTO: wrong version number').message).toContain('does not speak HTTPS');
	});

	it('names the address, except when the person cancelled', () => {
		expect(network('ECONNREFUSED').message).toContain(HOST);
		expect(network('ERR_CANCELED').message).toBe('Cancelled');
	});
});

describe('answers that are no success', () => {
	it.each([
		[401, 'credentials'], [403, 'forbidden'], [404, 'not-found'], [409, 'conflict'], [400, 'bad-request'], [500, 'server'], [503, 'server'],
	])('status %i is reported as %s', (status, kind) => {
		expect(fromResponse(status, '', HOST)).toMatchObject({ kind, status });
	});

	it('passes on the words of NiFi', () => {
		expect(fromResponse(409, 'Cannot start: not valid.', HOST).message).toBe('Cannot start: not valid.');
	});

	it('shortens an endless message', () => {
		expect(fromResponse(500, 'x'.repeat(5000), HOST).message).toHaveLength(1000);
	});

	it('takes only the title of an HTML error page', () => {
		const page = '<html><head><title>502 Bad Gateway</title></head><body>nginx</body></html>';
		expect(fromResponse(502, page, HOST).message).toBe('502 Bad Gateway');
		expect(fromResponse(502, '<html><body>no title</body></html>', HOST).message).toBe('NiFi failed with status 502.');
	});

	it('explains a refused host name for NiFi 1 and for NiFi 2', () => {
		const jetty = '<html><head><title>Error 400 Invalid SNI</title></head><body></body></html>';
		for (const body of [REJECTED_HOST_PAGE, jetty]) {
			expect(fromResponse(400, body, HOST)).toMatchObject({ kind: 'rejected-host', message: expect.stringContaining('nifi.web.proxy.host') });
		}
	});

	it('ignores a body that is no text', () => {
		expect(fromResponse(404, { some: 'json' }, HOST).message).toBe('NiFi could not find this component.');
	});
});

describe('isTransient', () => {
	it.each([408, 429, 500, 502, 503, 504])('a read is worth repeating after status %i', status => {
		expect(isTransient(fromResponse(status, '', HOST))).toBe(true);
	});

	it.each([400, 401, 403, 404, 409])('repeating does not help after status %i', status => {
		expect(isTransient(fromResponse(status, '', HOST))).toBe(false);
	});

	it('covers dropped connections but not certificates, cancelling or foreign errors', () => {
		expect(isTransient(network('ECONNRESET'))).toBe(true);
		expect(isTransient(network('CERT_HAS_EXPIRED'))).toBe(false);
		expect(isTransient(network('ERR_CANCELED'))).toBe(false);
		expect(isTransient(new Error('something else'))).toBe(false);
	});
});

describe('small helpers', () => {
	it('tell HTML from text and JSON', () => {
		expect(looksLikeHtml('  <!DOCTYPE html><html></html>')).toBe(true);
		expect(looksLikeHtml(REJECTED_HOST_PAGE)).toBe(true);
		expect(looksLikeHtml('a.b.c')).toBe(false);
		expect(looksLikeHtml({ html: true })).toBe(false);
	});

	it('describe anything that can be thrown', () => {
		expect(describeError(new NiFiError('server', 'broken'))).toBe('broken');
		expect(describeError('just text')).toBe('just text');
	});
});
