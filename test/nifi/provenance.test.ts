import { describe, expect, it } from 'vitest';
import type { NiFiClient } from '../../src/nifi/client.js';
import { eventKey, streamProvenance, type ProvenanceEvent, type ProvenanceOptions, type ProvenanceQuery } from '../../src/nifi/provenance.js';
import { useResources } from '../support/cleanup.js';
import { clientFor, failureOf } from '../support/client.js';
import type { FakeNiFi } from '../support/fake-nifi.js';

const resources = useResources();
const START = Date.UTC(2026, 11, 14, 19, 0, 0);
const HOUR_MS = 3_600_000;
const FAST: ProvenanceOptions = { pollIntervalMs: 1 };

async function readAll(client: NiFiClient, query: Partial<ProvenanceQuery> = {}, options: ProvenanceOptions = {}): Promise<ProvenanceEvent[]> {
	const events: ProvenanceEvent[] = [];
	for await (const page of streamProvenance(client, { maxResults: 1000, ...query }, { ...FAST, ...options })) events.push(...page);
	return events;
}

/** `count` events, `everyMs` apart, numbered from 1. */
const addEvents = (nifi: FakeNiFi, count: number, everyMs: number): void =>
	nifi.provenance.add(...Array.from({ length: count }, (_, i) => ({ eventId: i + 1, time: START + i * everyMs, componentId: 'generate' })));

const numbers = (events: readonly ProvenanceEvent[]): number[] => events.map(event => event.eventId);
const descending = (from: number, to: number): number[] => Array.from({ length: from - to + 1 }, (_, i) => from - i);

describe('provenance events', () => {
	it('are read with everything NiFi knows about them, newest first', async () => {
		const nifi = await resources.nifi();
		nifi.provenance.add(
			{ eventId: 1, time: START, componentId: 'generate', attributes: { filename: 'a', empty: null } },
			{
				eventId: 2, time: START + 5, componentId: 'generate', type: 'FORK',
				extra: { childUuids: ['c1', 'c2'], parentUuids: ['p1'], relationship: 'success', details: 'split', contentEqual: true, eventDuration: -1, groupId: 'g1', componentName: 'Generate' },
			},
		);
		const [fork, create] = await readAll(clientFor(nifi), { componentId: 'generate' });
		expect(fork).toMatchObject({
			eventId: 2, nodeId: null, nodeAddress: null, time: START + 5, type: 'FORK', childUuids: ['c1', 'c2'], parentUuids: ['p1'], relationship: 'success',
			details: 'split', contentEqual: true, durationMs: null, lineageMs: 40, sizeBytes: 1024, groupId: 'g1', componentName: 'Generate',
		});
		expect(create).toMatchObject({ eventId: 1, attributes: [{ name: 'filename', value: 'a' }, { name: 'empty', value: '' }], relationship: null });
	});

	it('get the right time from a server in a zone JavaScript cannot read', async () => {
		const nifi = await resources.nifi();
		nifi.provenance.configure({ utcOffsetMs: 2 * HOUR_MS, zone: 'IST' });
		nifi.provenance.add({ eventId: 1, time: START + 123, componentId: 'generate' });
		expect((await readAll(clientFor(nifi))).map(event => event.time)).toEqual([START + 123]);
	});

	it('with the same number on two nodes stay two events', async () => {
		const nifi = await resources.nifi({ nodes: ['node1', 'node2'] });
		nifi.provenance.add({ eventId: 7, node: 0, time: START, componentId: 'generate' }, { eventId: 7, node: 1, time: START + 1, componentId: 'generate' });
		const events = await readAll(clientFor(nifi));
		expect(events.map(event => [event.eventId, event.nodeAddress])).toEqual([[7, 'node2:8080'], [7, 'node1:8080']]);
		expect(new Set(events.map(eventKey)).size).toBe(2);
	});

	it('that NiFi sends without a number or a FlowFile are skipped', async () => {
		const nifi = await resources.nifi();
		nifi.provenance.add(
			{ eventId: 1, time: START, componentId: 'generate', extra: { flowFileUuid: undefined } },
			{ eventId: 2, time: START, componentId: 'generate', extra: { eventId: undefined } },
			{ eventId: 3, time: START, componentId: 'generate', extra: { eventTime: 'unreadable' } },
		);
		expect(await readAll(clientFor(nifi))).toMatchObject([{ eventId: 3, time: null }]);
	});
});

describe('a provenance query', () => {
	it('can be narrowed down by component, FlowFile, type and time', async () => {
		const nifi = await resources.nifi();
		nifi.provenance.add(
			{ eventId: 1, time: START - HOUR_MS, componentId: 'a', type: 'SEND', flowFileUuid: 'f1' },
			{ eventId: 2, time: START, componentId: 'a', type: 'SEND', flowFileUuid: 'f1' },
			{ eventId: 3, time: START, componentId: 'a', type: 'DROP', flowFileUuid: 'f1' },
			{ eventId: 4, time: START, componentId: 'b', type: 'SEND', flowFileUuid: 'f1' },
			{ eventId: 5, time: START, componentId: 'a', type: 'SEND', flowFileUuid: 'f2' },
			{ eventId: 6, time: START + HOUR_MS, componentId: 'a', type: 'SEND', flowFileUuid: 'f1' },
		);
		const events = await readAll(clientFor(nifi), { componentId: 'a', flowFileUuid: 'f1', eventType: 'SEND', since: START - 1000, until: START + 1000 });
		expect(numbers(events)).toEqual([2]);
		expect(nifi.provenance.asked).toMatchObject([{
			searchTerms: { ProcessorID: { value: 'a' }, FlowFileUUID: { value: 'f1' }, EventType: { value: 'SEND' } },
			startDate: '12/14/2026 18:59:59 GMT', endDate: '12/14/2026 19:00:01 GMT',
		}]);
	});

	it('is polled with summaries, downloaded once and then removed from NiFi', async () => {
		const nifi = await resources.nifi();
		nifi.provenance.configure({ pollsUntilFinished: 3 });
		addEvents(nifi, 5, 10);
		expect(await readAll(clientFor(nifi))).toHaveLength(5);
		const reads = nifi.requests.filter(r => r.method === 'GET' && r.path.startsWith('/provenance/')).map(r => r.query.summarize);
		expect(reads).toEqual(['true', 'true', 'true', 'false']);
		expect(nifi.provenance.open).toBe(0);
	});

	it('that never finishes ends with an explanation, and is removed', async () => {
		const nifi = await resources.nifi();
		nifi.provenance.configure({ pollsUntilFinished: Infinity });
		const error = await failureOf(readAll(clientFor(nifi), {}, { pollTimeoutMs: 20 }));
		expect(error).toMatchObject({ kind: 'timeout', message: expect.stringContaining('did not finish') });
		expect(nifi.provenance.open).toBe(0);
	});

	it('is removed from NiFi when the analysis is cancelled meanwhile', async () => {
		const nifi = await resources.nifi();
		nifi.provenance.configure({ pollsUntilFinished: Infinity });
		const abort = new AbortController();
		const failure = failureOf(readAll(clientFor(nifi), {}, { signal: abort.signal }));
		await expect.poll(() => nifi.provenance.open).toBe(1);
		abort.abort();
		expect(await failure).toMatchObject({ kind: 'cancelled' });
		await expect.poll(() => nifi.provenance.open).toBe(0);
	});

	it('that NiFi cannot answer is an error with the reason', async () => {
		const nifi = await resources.nifi();
		nifi.provenance.configure({ errors: ['Failed to perform query: index is corrupt'] });
		expect(await failureOf(readAll(clientFor(nifi)))).toMatchObject({ kind: 'server', message: expect.stringContaining('index is corrupt') });
		nifi.fail({ path: /provenance$/, status: 200, body: '{}', contentType: 'application/json' });
		expect(await failureOf(readAll(clientFor(nifi)))).toMatchObject({ kind: 'server', message: 'NiFi did not start the provenance query.' });
	});

	it('still returns its events when NiFi fails to remove it', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ method: 'DELETE', path: /provenance/, status: 500 });
		addEvents(nifi, 2, 10);
		expect(await readAll(clientFor(nifi))).toHaveLength(2);
	});
});

describe('more events than fit on one page', () => {
	/** As `streamProvenance` expects it: a limited query returns the newest matches. */
	const nifiThatPicksTheNewest = async (): Promise<FakeNiFi> => {
		const nifi = await resources.nifi();
		nifi.provenance.configure({ selection: 'newest' });
		return nifi;
	};

	it('are all read, newest first and each one once', async () => {
		const nifi = await nifiThatPicksTheNewest();
		addEvents(nifi, 95, 400);
		expect(numbers(await readAll(clientFor(nifi), {}, { pageSize: 10 }))).toEqual(descending(95, 1));
		expect(nifi.provenance.open).toBe(0);
	});

	it('are all read when many share one second, more than a page holds', async () => {
		const nifi = await nifiThatPicksTheNewest();
		addEvents(nifi, 60, 0);
		nifi.provenance.add({ eventId: 61, time: START + 5000, componentId: 'generate' }, { eventId: 62, time: START - 5000, componentId: 'generate' });
		const events = await readAll(clientFor(nifi), {}, { pageSize: 10 });
		expect(numbers(events).toSorted((a, b) => a - b)).toEqual(descending(62, 1).reverse());
	});

	it('stop at the number that was asked for', async () => {
		const nifi = await nifiThatPicksTheNewest();
		addEvents(nifi, 95, 400);
		expect(numbers(await readAll(clientFor(nifi), { maxResults: 25 }, { pageSize: 10 }))).toEqual(descending(95, 71));
	});

	it('end instead of looping forever when one second holds more than was asked for', async () => {
		const nifi = await nifiThatPicksTheNewest();
		addEvents(nifi, 50, 0);
		expect(await readAll(clientFor(nifi), { maxResults: 20 }, { pageSize: 5 })).toHaveLength(20);
	});

	it('end when NiFi sends full pages without readable times', async () => {
		const nifi = await nifiThatPicksTheNewest();
		nifi.provenance.add(...[1, 2, 3].map(eventId => ({ eventId, time: START, componentId: 'generate', extra: { eventTime: '' } })));
		expect(await readAll(clientFor(nifi), {}, { pageSize: 2 })).toHaveLength(2);
	});
});

/** When more events match than fit, NiFi 1.28 and 2.2 were both seen to return the oldest ones, listed newest first. */
describe('more events than fit on one page, on a NiFi that picks events like the real one', () => {
	it('are all read', async () => {
		const nifi = await resources.nifi();
		addEvents(nifi, 95, 400);
		expect(numbers(await readAll(clientFor(nifi), {}, { pageSize: 10 }))).toEqual(descending(95, 1));
	});

	it('are the newest ones when only some were asked for, as nifi_trace promises', async () => {
		const nifi = await resources.nifi();
		addEvents(nifi, 95, 400);
		expect(numbers(await readAll(clientFor(nifi), { maxResults: 10 }))).toEqual(descending(95, 86));
	});

	it.each(['oldest', 'newest', 'any'] as const)('are all read once from a flow that runs unevenly, when NiFi picks the %s ones', async selection => {
		for (let seed = 1; seed <= 3; seed++) {
			const next = random(seed);
			const nifi = await resources.nifi();
			nifi.provenance.configure({ selection, pollsUntilFinished: 0, now: START + 3 * HOUR_MS + Math.floor(next() * 1000) });
			// Bursts in one instant, steady stretches and long breaks.
			const times = Array.from({ length: 150 }).reduce<number[]>(all => [...all, (all.at(-1) ?? START) + [0, 0, 3, 400, 2500, 90_000][Math.floor(next() * 6)]!], []);
			nifi.provenance.add(...times.map((time, i) => ({ eventId: i + 1, time, componentId: 'generate' })));

			const all = await readAll(clientFor(nifi), {}, { pageSize: 10 });
			expect(numbers(all).toSorted((a, b) => b - a)).toEqual(descending(150, 1));
			expect(all.map(event => event.time)).toEqual(times.toReversed());
			const since = times[60] ?? START;
			expect(await readAll(clientFor(nifi), { since: since + 1 }, { pageSize: 10 })).toHaveLength(times.filter(time => time >= Math.floor((since + 1) / 1000) * 1000).length);
		}
	}, 30_000);

	it('take few queries, also after a long break', async () => {
		const nifi = await resources.nifi();
		nifi.provenance.configure({ now: START + 30 * 24 * HOUR_MS });
		addEvents(nifi, 1000, 250);
		expect(await readAll(clientFor(nifi), {}, { pageSize: 100 })).toHaveLength(1000);
		expect(nifi.provenance.asked.length).toBeLessThan(45);
	});
});

/** The same numbers on every run. */
function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 48_271) % 2_147_483_647;
		return state / 2_147_483_647;
	};
}
