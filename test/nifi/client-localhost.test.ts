import { describe, expect, it } from 'vitest';
import { createNiFiClient } from '../../src/nifi/client.js';
import { getInfo } from '../../src/nifi/reads.js';
import { useResources } from '../support/cleanup.js';
import { failureOf } from '../support/client.js';

const resources = useResources();
const NOWHERE = 'nowhere.invalid';
const ask = (url: string, localhostAddress: string) => getInfo(createNiFiClient({ url, localhostAddress, retryDelaysMs: [] }));

/** In a container, `localhost` is the container. Docker Compose says where the computer around it is. */
describe('localhost can lead to another computer', () => {
	it('and NiFi still gets the name that the person typed', async () => {
		const nifi = await resources.nifi({ version: '2.2.0' });
		const { port } = new URL(nifi.url);
		expect(await ask(`http://localhost:${port}`, '127.0.0.1')).toMatchObject({ version: '2.2.0' });
		expect(nifi.requests.map(request => request.headers.host)).toEqual([`localhost:${port}`]);
		expect(await failureOf(ask(`http://localhost:${port}`, NOWHERE))).toMatchObject({ kind: 'unreachable' });
	});

	it('and every other address stays what it is', async () => {
		const nifi = await resources.nifi({ version: '2.2.0' });
		expect(await ask(nifi.url.replace('localhost', '127.0.0.1'), NOWHERE)).toMatchObject({ version: '2.2.0' });
	});
});
