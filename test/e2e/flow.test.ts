/**
 * The whole application against real NiFi: 1.28, 2.2 and a 1.28 cluster.
 *
 *   docker compose -f test/e2e/docker-compose.yml --profile v1 --profile v2 --profile cluster up -d
 *   pnpm test:e2e
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNiFiClient, type NiFiClient } from '../../src/nifi/client.js';
import { eventKey, streamProvenance, type ProvenanceQuery } from '../../src/nifi/provenance.js';
import type { AnalysisDetails, AnalysisInfo, AnalysisReport, GroupFlow, SqlResult } from '../../src/shared/api.js';
import { startApp, type Browser, type RunningApp } from '../support/app.js';
import { useResources } from '../support/cleanup.js';
import { eventually, openOwnGroup, type OwnGroup } from './own-group.js';
import { TARGETS, type Target } from './seed.js';

const FIRST_HISTORY_MS = 150_000;

describe.each(Object.values(TARGETS) as readonly Target[])('NiFi $name', target => {
	const resources = useResources('all');
	let own: OwnGroup;
	let app: RunningApp;
	let browser: Browser;
	let client: NiFiClient;

	/** The limit counts on every node, so on a cluster the number of FlowFiles alone does not tell. */
	const percentFull = async (): Promise<number> => {
		const { flow } = (await own.http.get(`/flow/process-groups/${own.seeded.deliverId}`)).data.processGroupFlow;
		return flow.connections.find((connection: { component: { name: string } }) => connection.component.name === 'to enrich').status.aggregateSnapshot.percentUseCount as number;
	};

	async function analyse(request: { readonly groupId?: string; readonly provenanceEvents: number }): Promise<string> {
		const { id } = (await browser.post('/analyses', { groupId: own.id, ...request })).body as AnalysisInfo;
		const ended = await eventually('the analysis has ended', async () => {
			const details = (await browser.get(`/analyses/${id}`)).body as AnalysisDetails;
			return details.finishedAt !== null && details;
		}, 120_000);
		expect(ended).toMatchObject({ state: 'completed', error: null });
		return id;
	}
	const query = async (id: string, sql: string): Promise<SqlResult['rows']> => {
		const { status, body } = await browser.post(`/analyses/${id}/query`, { sql });
		expect({ status, body }).toMatchObject({ status: 200 });
		return (body as SqlResult).rows;
	};

	beforeAll(async () => {
		own = await openOwnGroup(target);
		resources.defer(own.remove);
		const login = { url: target.url, username: target.username ?? '', password: target.password ?? '' };
		client = createNiFiClient({ ...login, verifyTls: false });
		app = await startApp(resources);
		browser = app.browser();
		expect((await browser.post('/session', { ...login, verifyTls: false })).status).toBe(201);

		await eventually('the queue in front of the slow step is full', async () => await percentFull() >= 100);
		// NiFi writes its first history entry after a minute.
		await eventually('there is history', async () =>
			(await own.http.get(`/flow/processors/${own.seeded.slowId}/status/history`)).data.statusHistory.aggregateSnapshots.length > 1, FIRST_HISTORY_MS);
	});

	it('tells its version and whether it is a cluster', async () => {
		const version = target.name === 'v2' ? /^2\./ : /^1\./;
		expect((await browser.get('/session')).body).toMatchObject({ url: target.url, nifi: { version: expect.stringMatching(version) } });
		const cluster = target.name === 'cluster' ? { clustered: true, connectedNodes: 2, totalNodes: 2 } : { clustered: false };
		expect((await browser.get('/status')).body).toMatchObject({ cluster });
	});

	it('is read completely, with event times that are right in every time zone', async () => {
		const id = await analyse({ provenanceEvents: 300 });
		const now = Date.now();
		const details = (await browser.get(`/analyses/${id}`)).body as AnalysisDetails;
		expect(details.summary).toMatchObject({ groupName: own.name, groups: 4, processors: 7, connections: 6, issues: 0 });
		expect(await query(id, "SELECT name FROM processors_info WHERE run_status = 'Invalid'")).toEqual([['Call billing API']]);
		expect(await query(id, "SELECT value FROM processors_properties WHERE name = 'order.region'")).toEqual([['north']]);

		const [[events = 0, untimed = null, oldest = 0, newest = 0] = []] = await query(id, 'SELECT count(*), sum(event_time IS NULL), min(event_time), max(event_time) FROM provenance_events');
		expect(events).toBeGreaterThan(100);
		expect(untimed).toBe(0);
		expect(oldest).toBeGreaterThan(own.startedAt - 5000);
		expect(newest).toBeLessThan(now + 5000);
		expect(await query(id, `SELECT count(*) FROM provenance_events e WHERE NOT EXISTS (SELECT 1 FROM provenance_events_attributes a WHERE a.event_id = e.id AND a.name = 'filename')`)).toEqual([[0]]);
	});

	it('gives the findings a person would point at', async () => {
		const id = await analyse({ provenanceEvents: 0 });
		const { findings } = (await browser.get(`/analyses/${id}/report`)).body as AnalysisReport;
		const found = findings.map(finding => `${finding.kind}: ${finding.component.name}`);
		// Not “overloaded” yet: NiFi's history is a sum over five minutes, and this flow has only run for one or two.
		expect(found).toEqual(expect.arrayContaining(['back-pressure: Slow enrich', 'invalid: Call billing API', 'errors: Write invoice']));
		expect(findings[0]?.component.name).toBe('Slow enrich');
		expect(found.filter(text => /Generate orders|Tag order|Audit log|Billing tick/.test(text))).toEqual([]);
	});

	it('gives up every event, however small the pages are, and the newest first', async () => {
		let until = 0;
		const read = async (change: Partial<ProvenanceQuery>, pageSize: number): Promise<string[]> => {
			const keys: string[] = [];
			for await (const page of streamProvenance(client, { componentId: own.seeded.generateId, until, maxResults: 100_000, ...change }, { pageSize })) keys.push(...page.map(eventKey));
			return keys;
		};
		const all = await eventually('there are events for several pages', async () => {
			until = Date.now() - 2000;
			const events = await read({}, 50_000);
			return events.length > 200 && events;
		});
		const paged = await read({}, 40);
		expect(paged).toHaveLength(all.length);
		expect(new Set(paged)).toEqual(new Set(all));
		// Within one second the order is open, so compare with what is clearly newer and clearly older.
		const latest = await read({ maxResults: 30 }, 40);
		expect(latest).toHaveLength(30);
		expect(all.slice(0, 60)).toEqual(expect.arrayContaining(latest));
	});

	/** The fake NiFi of the other tests does the same. Should this ever fail, it has to change too. */
	it('picks the oldest events, not the newest, when more match than asked for', async () => {
		const request = { maxResults: 10, summarize: true, incrementalResults: false, searchTerms: { ProcessorID: { value: own.seeded.generateId } } };
		const { provenance } = (await own.http.post('/provenance', { provenance: { request } })).data;
		const { results } = await eventually('the query has finished', async () => {
			const current = (await own.http.get(`/provenance/${provenance.id}`)).data.provenance;
			return current.finished && current;
		});
		await own.http.delete(`/provenance/${provenance.id}`);
		const numbers = (results.provenanceEvents as ReadonlyArray<{ eventId: number }>).map(event => event.eventId);
		for await (const [newest] of streamProvenance(client, { componentId: own.seeded.generateId, maxResults: 1 })) {
			expect(Math.max(...numbers)).toBeLessThan((newest?.eventId ?? 0) - 10);
		}
	});

	it.runIf(target.name === 'cluster')('keeps both events when two nodes give them the same number', async () => {
		const shared = await eventually('both nodes have used the same numbers', async () => {
			const id = await analyse({ provenanceEvents: 1000 });
			const rows = await query(id, `
				SELECT e.nifi_event_id, count(*), count(DISTINCT e.node_id), min((SELECT count(*) FROM provenance_events_attributes a WHERE a.event_id = e.id))
				FROM provenance_events e GROUP BY e.nifi_event_id HAVING count(*) > 1`);
			expect(((await browser.get(`/analyses/${id}/report`)).body as AnalysisReport).issues).toEqual([]);
			return rows.length > 0 && rows;
		});
		for (const [, events, nodes, attributes] of shared) {
			expect([events, nodes]).toEqual([2, 2]);
			expect(attributes).toBeGreaterThan(0);
		}
	});

	it('shows a property that consists of a blank as it is', async () => {
		const { slowId, deliverId } = own.seeded;
		const { data: slow } = await own.http.get(`/processors/${slowId}`);
		const created = await own.http.post(`/process-groups/${deliverId}/processors`, {
			revision: { version: 0 },
			component: { name: 'Blank delimiter', type: slow.component.type, bundle: slow.component.bundle, position: { x: 600, y: 0 }, config: { properties: { 'Argument Delimiter': ' ' } } },
		});
		expect(created.data.component.config.properties['Argument Delimiter']).toBe(' ');
		const { processors } = (await browser.get(`/groups/${deliverId}`)).body as GroupFlow;
		expect(processors.find(processor => processor.id === created.data.id)?.properties['Argument Delimiter']).toBe(' ');
		await own.http.delete(`/processors/${created.data.id}?version=${created.data.revision.version}`);
	});

	describe.runIf(target.username)('signing in', () => {
		const attempt = async (change: object) => (await app.browser().post('/session', { url: target.url, username: target.username, password: target.password, ...change })).body;

		it('explains a wrong password and a certificate that cannot be verified', async () => {
			expect(await attempt({ password: 'wrong' })).toMatchObject({ kind: 'credentials' });
			expect(await attempt({ verifyTls: true })).toMatchObject({ kind: 'certificate' });
		});

		it('explains that NiFi does not accept this address', async () => {
			expect(await attempt({ url: target.url.replace('localhost', '127.0.0.1') })).toMatchObject({ kind: 'rejected-host' });
		});
	});
});
