import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createNiFiClient } from '../../src/nifi/client.js';
import { getInfo } from '../../src/nifi/reads.js';
import { useResources } from '../support/cleanup.js';
import { failureOf, LOGIN } from '../support/client.js';

const resources = useResources();

/** Some server that is no NiFi, or one that behaves badly on purpose. */
async function serve(answer: RequestListener): Promise<string> {
	const server = createServer(answer);
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	resources.defer(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('a server that is no NiFi', () => {
	it('cannot fill the memory with an endless answer', async () => {
		let sent = 0;
		const url = await serve((_, response) => {
			const more = (): void => {
				while (!response.destroyed && response.write(Buffer.alloc(64 * 1024, 'x'))) sent += 64 * 1024;
				if (!response.destroyed) response.once('drain', more);
			};
			more();
		});
		expect(await failureOf(createNiFiClient({ url, ...LOGIN }).login())).toMatchObject({ kind: 'not-nifi', message: expect.stringContaining('far more data than NiFi does') });
		expect(await failureOf(getInfo(createNiFiClient({ url })))).toMatchObject({ kind: 'not-nifi' });
		expect(sent).toBeLessThan(64 * 1024 * 1024);
	});

	it('cannot keep a request open for ever by sending a byte now and then', async () => {
		const url = await serve((_, response) => {
			const timer = setInterval(() => response.write(' '), 20);
			response.once('close', () => clearInterval(timer));
		});
		const startedAt = performance.now();
		expect(await failureOf(createNiFiClient({ url }).get('/flow/status', { timeoutMs: 200, retry: false }))).toMatchObject({ kind: 'timeout' });
		expect(performance.now() - startedAt).toBeLessThan(2000);
	});

	it('does not get the password by sending us on to it', async () => {
		const reached = vi.fn();
		const other = await serve((request, response) => { reached(request.url); response.end('a.b.c'); });
		const url = await serve((_, response) => { response.writeHead(307, { Location: `${other}/nifi-api/access/token` }); response.end(); });
		expect(await failureOf(createNiFiClient({ url, ...LOGIN }).login())).toMatchObject({ kind: 'not-nifi', message: expect.stringContaining(`sends visitors on to ${other}. If that is your NiFi, enter that address instead.`) });
		expect(reached).not.toHaveBeenCalled();
	});

	it('that sends us to its own login page is reported as that', async () => {
		const url = await serve((_, response) => { response.writeHead(302, { Location: '/login' }); response.end(); });
		expect(await failureOf(getInfo(createNiFiClient({ url })))).toMatchObject({ kind: 'not-nifi', message: expect.stringContaining('login page') });
	});
});

it('requests go straight to NiFi, whatever proxy this computer is set up with', async () => {
	const reached = vi.fn();
	const proxy = await serve((request, response) => { reached(request.url); response.end('{}'); });
	vi.stubEnv('HTTP_PROXY', proxy);
	vi.stubEnv('http_proxy', proxy);
	resources.defer(() => void vi.unstubAllEnvs());
	const nifi = await resources.nifi();
	expect(await getInfo(createNiFiClient({ url: nifi.url }))).toMatchObject({ version: '1.28.0' });
	expect(reached).not.toHaveBeenCalled();
});
