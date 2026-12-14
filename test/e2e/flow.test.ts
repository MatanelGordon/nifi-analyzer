/**
 * The whole application against real NiFi: 1.28, 2.2 and a 1.28 cluster.
 *
 *   docker compose -f test/e2e/docker-compose.yml --profile v1 --profile v2 --profile cluster up -d
 *   pnpm test:e2e
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNiFiClient, type NiFiClient } from '../../src/nifi/client.js';
import { eventKey, streamProvenance, type ProvenanceQuery } from '../../src/nifi/provenance.js';
import type { AnalysisDetails, AnalysisInfo, AnalysisReport, ChangeRequest, SqlResult } from '../../src/shared/api.js';
import { startApp, type Browser, type RunningApp } from '../support/app.js';
import { useResources } from '../support/cleanup.js';
import { connectTo, type Ai } from '../support/mcp.js';
import { eventually, openOwnGroup, type OwnGroup } from './own-group.js';
import { TARGETS, type Target } from './seed.js';

const FIRST_HISTORY_MS = 150_000;

describe.each(Object.values(TARGETS) as readonly Target[])('NiFi $name', target => {
	const resources = useResources('all');
	let own: OwnGroup;
	let app: RunningApp;
	let browser: Browser;
	let ai: Ai;
	let client: NiFiClient;

	/** The limit counts on every node, so on a cluster the number of FlowFiles alone does not tell. */
	const percentFull = async (): Promise<number> => {
		const { flow } = (await own.http.get(`/flow/process-groups/${own.seeded.deliverId}`)).data.processGroupFlow;
		return flow.connections.find((connection: { component: { name: string } }) => connection.component.name === 'to enrich').status.aggregateSnapshot.percentUseCount as number;
	};
	const stateOf = async (id: string): Promise<string> => (await own.http.get(`/processors/${id}`)).data.component.state as string;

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
	/** Calls a tool, and answers the approval in the web page. */
	async function decide(decision: 'approve' | 'reject', tool: string, input: Readonly<Record<string, unknown>>) {
		const answer = ai.call(tool, input);
		const refused = answer.then(result => { throw new Error(`No approval was asked for: ${result.text}`); });
		const waiting = eventually('a change waits for approval', async () => ((await browser.get('/changes')).body as readonly ChangeRequest[]).find(change => change.state === 'waiting'));
		const change = await Promise.race([waiting, refused]);
		await browser.post(`/changes/${change.id}`, { decision });
		return { change, ...await answer };
	}

	beforeAll(async () => {
		own = await openOwnGroup(target);
		resources.defer(own.remove);
		const login = { url: target.url, username: target.username ?? '', password: target.password ?? '' };
		client = createNiFiClient({ ...login, verifyTls: false });
		app = await startApp(resources);
		browser = app.browser();
		expect((await browser.post('/session', { ...login, verifyTls: false })).status).toBe(201);
		const { token } = (await browser.post('/mcp-token')).body as { token: string };
		ai = await connectTo(resources, app.url, token);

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

	it('is changed by an AI client only after approval: a whole plan at once', async () => {
		const steps = [
			{ do: 'create_group', as: 'archive', name: 'Archive', parent: own.name },
			{ do: 'import_flow', as: 'audit', flow: own.seeded.flowId, registry: own.registryName, bucket: own.seeded.bucketId, parent: '$archive', name: 'Audit of orders' },
			{ do: 'create_port', as: 'door', direction: 'input', name: 'orders', group: '$archive' },
			{ do: 'connect', from: '$door', to: '$audit' },
			{ do: 'set_state', component: '$audit', action: 'start' },
		];
		const { change, text } = await decide('approve', 'nifi_apply_plan', { steps, reason: 'Keep a copy of every order' });
		expect(change.steps.map(step => step.summary)).toEqual([
			expect.stringMatching(/^Create process group “Archive” in process group “e2e /), expect.stringMatching(/^Import “audit-trail” version 1 .* as “Audit of orders”$/),
			'Create input port “orders” in the new “Archive”', 'Connect the new “orders” to the new “Audit of orders”', 'Start everything in the new “Audit of orders”',
		]);
		expect(text).toMatch(/^Approved and done\./);

		const inside = (await own.http.get(`/flow/process-groups/${own.id}`)).data.processGroupFlow.flow;
		const archive = inside.processGroups.find((group: { component: { name: string } }) => group.component.name === 'Archive');
		const { flow } = (await own.http.get(`/flow/process-groups/${archive.id}`)).data.processGroupFlow;
		expect(flow.processGroups[0]).toMatchObject({ component: { name: 'Audit of orders', versionControlInformation: { flowName: 'audit-trail' } } });
		expect(flow.processGroups[0].runningCount).toBeGreaterThan(0);
		expect(flow.connections).toHaveLength(1);
	});

	it('is stopped and started by path, and left alone when the user says no', async () => {
		const component = `${own.name} / Deliver / Slow enrich`;
		const stop = { component, action: 'stop' };
		expect((await decide('reject', 'nifi_set_state', stop)).text).toContain('The user rejected this.');
		expect(await stateOf(own.seeded.slowId)).toBe('RUNNING');
		// It is in the middle of a task, so this has to wait for the end of it.
		expect((await decide('approve', 'nifi_set_state', stop)).text).toContain('is now stopped');
		expect(await stateOf(own.seeded.slowId)).toBe('STOPPED');
		expect((await decide('approve', 'nifi_set_state', { component: own.seeded.slowId, action: 'start' })).text).toContain('Approved and done.');
		expect(await stateOf(own.seeded.slowId)).toBe('RUNNING');
		expect(await ai.call('nifi_set_state', { component: `${own.name} / Billing / Call billing API`, action: 'start' })).toMatchObject({ isError: true, text: expect.stringContaining('cannot start until this is fixed') });
	});

	it('shows a property that consists of a blank as it is', async () => {
		const { slowId, deliverId } = own.seeded;
		const { data: slow } = await own.http.get(`/processors/${slowId}`);
		const created = await own.http.post(`/process-groups/${deliverId}/processors`, {
			revision: { version: 0 },
			component: { name: 'Blank delimiter', type: slow.component.type, bundle: slow.component.bundle, position: { x: 600, y: 0 }, config: { properties: { 'Argument Delimiter': ' ' } } },
		});
		expect(created.data.component.config.properties['Argument Delimiter']).toBe(' ');
		const { text } = await ai.call('nifi_show_component', { component: created.data.id });
		expect(text).toContain('Argument Delimiter =  ');
		expect(text).not.toContain('Argument Delimiter = ;');
		await own.http.delete(`/processors/${created.data.id}?version=${created.data.revision.version}`);
	});

	it('reports the messages of a group with everything inside it', async () => {
		expect((await ai.call('nifi_messages', { component: `${own.name} / Billing` })).text).toContain('Write invoice');
		expect((await ai.call('nifi_messages', { component: own.name })).text).toContain('Write invoice');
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
