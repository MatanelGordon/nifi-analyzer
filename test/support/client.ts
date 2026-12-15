import { createNiFiClient, type NiFiClient, type NiFiClientOptions } from '../../src/nifi/client.js';
import type { FakeNiFi } from './fake-nifi.js';

export const LOGIN = { username: 'admin', password: 'test-only-password' } as const;

/** A client that retries as often as the real one, but without waiting. */
export function clientFor(nifi: FakeNiFi, options: Partial<NiFiClientOptions> = {}): NiFiClient {
	return createNiFiClient({ url: nifi.url, retryDelaysMs: [1, 1, 1], ...options });
}

/** The error a promise fails with. Fails the test when it does not fail. */
export async function failureOf(work: Promise<unknown>): Promise<Error> {
	const outcome = await work.then(() => null, (error: unknown) => error);
	if (outcome === null) throw new Error('Expected a failure, but it worked.');
	if (!(outcome instanceof Error)) throw new Error(`Failed with something that is no error: ${String(outcome)}`);
	return outcome;
}
