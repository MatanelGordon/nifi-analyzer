import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { createConnectionRegistry } from '../../src/server/connections.js';
import { createNiFiClient, type NiFiClientOptions } from '../../src/nifi/client.js';
import { getInfo } from '../../src/nifi/reads.js';
import { useResources } from '../support/cleanup.js';
import { failureOf } from '../support/client.js';

const resources = useResources();

const hasOpenSsl = (() => {
	try {
		execFileSync('openssl', ['version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
})();

/** A NiFi with a self-signed certificate, made on the spot so that no key is kept in the repository. */
async function startSecureNiFi(name: 'localhost' | 'another-host'): Promise<{ url: string; certificate: string }> {
	const directory = resources.tempDir();
	const [key, certificate] = [path.join(directory, 'key.pem'), path.join(directory, 'cert.pem')];
	execFileSync('openssl', [
		'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', certificate,
		'-days', '2', '-subj', `/CN=${name}`, '-addext', `subjectAltName=DNS:${name}`,
	], { stdio: 'ignore' });
	const server = createServer({ key: readFileSync(key), cert: readFileSync(certificate) }, (_, response) => {
		response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ about: { version: '2.2.0', timezone: 'UTC' } }));
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	resources.defer(() => {
		server.closeAllConnections();
		server.close();
	});
	return { url: `https://localhost:${(server.address() as AddressInfo).port}`, certificate };
}

describe.skipIf(!hasOpenSsl)('a self-signed certificate', () => {
	const ask = (url: string, options: Partial<NiFiClientOptions> = {}) => getInfo(createNiFiClient({ url, retryDelaysMs: [], ...options }));

	it('is accepted unless checking is switched on', async () => {
		const { url } = await startSecureNiFi('localhost');
		expect(await ask(url)).toMatchObject({ version: '2.2.0' });
	});

	it('is refused when checking is on, and the message says what to do', async () => {
		const { url } = await startSecureNiFi('localhost');
		expect(await failureOf(ask(url, { verifyTls: true }))).toMatchObject({ kind: 'certificate', message: expect.stringContaining('NIFI_CA_FILE') });
	});

	it('is accepted when it is the one that was provided, but not for another host', async () => {
		const own = await startSecureNiFi('localhost');
		expect(await ask(own.url, { caFile: own.certificate })).toMatchObject({ version: '2.2.0' });
		const other = await startSecureNiFi('another-host');
		expect(await failureOf(ask(other.url, { caFile: other.certificate }))).toMatchObject({ kind: 'certificate' });
	});

	it('is checked against NIFI_CA_FILE without also setting NIFI_VERIFY_TLS', async () => {
		const [trusted, impostor] = [await startSecureNiFi('localhost'), await startSecureNiFi('localhost')];
		const config = loadConfig({ NIFI_CA_FILE: trusted.certificate });
		const signIn = createConnectionRegistry(config.nifi).signIn({ url: impostor.url, username: '', password: '', verifyTls: config.nifi.verifyTls });
		expect(await failureOf(signIn)).toMatchObject({ kind: 'certificate' });
	});
});
