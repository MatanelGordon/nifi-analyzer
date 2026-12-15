/**
 * Builds a small but realistic flow in a real NiFi, using raw REST calls on purpose:
 * the fixture must not depend on the code it is used to test.
 */
import axios, { type AxiosInstance } from 'axios';
import https from 'node:https';

export interface Target {
	readonly name: string;
	readonly url: string;
	readonly username?: string;
	readonly password?: string;
}

export const TARGETS = {
	v1: { name: 'v1', url: 'https://localhost:18443', username: 'admin', password: 'e2e-only-password' },
	v2: { name: 'v2', url: 'https://localhost:28443', username: 'admin', password: 'e2e-only-password' },
	cluster: { name: 'cluster', url: 'http://localhost:38080' },
} as const satisfies Record<string, Target>;

export const REGISTRY_URL = 'http://localhost:18081';
const REGISTRY_URL_FROM_NIFI = 'http://registry:18080';
const REVISION = { version: 0 };

type Entity = { id: string; revision: unknown; component: any };
type Bundle = { group: string; artifact: string; version: string };

export interface SeededFlow {
	readonly ingestId: string;
	readonly deliverId: string;
	readonly billingId: string;
	readonly generateId: string;
	readonly slowId: string;
	readonly invalidId: string;
	readonly failingId: string;
	readonly registryClientId: string;
	readonly bucketId: string;
	readonly flowId: string;
}

export async function connect(target: Target): Promise<AxiosInstance> {
	const http = axios.create({
		baseURL: `${target.url}/nifi-api`,
		httpsAgent: new https.Agent({ rejectUnauthorized: false, keepAlive: true }),
		timeout: 60_000,
	});
	http.interceptors.response.use(undefined, error => {
		const { config, response } = error;
		throw new Error(`${config?.method} ${config?.url} -> ${response?.status}: ${JSON.stringify(response?.data ?? error.message).slice(0, 600)}`);
	});
	if (target.username && target.password) {
		const { data } = await http.post('/access/token', new URLSearchParams({ username: target.username, password: target.password }));
		http.defaults.headers.common.Authorization = `Bearer ${data}`;
	}
	return http;
}

export async function waitUntilReady(target: Target, timeoutMs = 300_000): Promise<AxiosInstance> {
	const deadline = Date.now() + timeoutMs;
	let last: unknown;
	while (Date.now() < deadline) {
		try {
			const http = await connect(target);
			const { data } = await http.get('/flow/cluster/summary');
			const { clustered, connectedNodeCount, totalNodeCount } = data.clusterSummary;
			if (!clustered || (connectedNodeCount === 2 && totalNodeCount === 2)) return http;
			last = `${connectedNodeCount}/${totalNodeCount} nodes connected`;
		} catch (error) {
			last = error;
		}
		await new Promise(resolve => setTimeout(resolve, 3000));
	}
	throw new Error(`${target.name} was not ready in time: ${String(last)}`);
}

async function bundles(http: AxiosInstance): Promise<(type: string) => Bundle> {
	const { data } = await http.get('/flow/processor-types');
	const byType = new Map<string, Bundle>(data.processorTypes.map((t: any) => [t.type, t.bundle]));
	return type => {
		const bundle = byType.get(type);
		if (!bundle) throw new Error(`Processor type ${type} is not available`);
		return bundle;
	};
}

export async function seedFlow(http: AxiosInstance): Promise<SeededFlow> {
	const bundleOf = await bundles(http);
	const post = async (path: string, component: object, query = ''): Promise<Entity> =>
		(await http.post(`${path}${query}`, { revision: REVISION, component })).data;

	const group = (parent: string, name: string, x: number, y: number) =>
		post(`/process-groups/${parent}/process-groups`, { name, position: { x, y } });
	const processor = (parent: string, name: string, type: string, y: number, config: object) =>
		post(`/process-groups/${parent}/processors`, { name, type, bundle: bundleOf(type), position: { x: 0, y }, config });
	const end = (entity: Entity, type = 'PROCESSOR') => ({ id: entity.id, groupId: entity.component.parentGroupId, type });
	const connection = (parent: string, source: object, destination: object, extra: object = {}) =>
		post(`/process-groups/${parent}/connections`, { source, destination, ...extra });

	const root = (await http.get('/flow/process-groups/root')).data.processGroupFlow.id as string;
	const ingest = await group(root, 'Ingest', 0, 0);
	const deliver = await group(root, 'Deliver', 600, 0);
	const billing = await group(root, 'Billing', 0, 400);

	const generate = await processor(ingest.id, 'Generate orders', 'org.apache.nifi.processors.standard.GenerateFlowFile', 0, {
		schedulingPeriod: '1 sec',
		properties: { 'File Size': '1 KB', 'Batch Size': '5' },
	});
	const tag = await processor(ingest.id, 'Tag order', 'org.apache.nifi.processors.attributes.UpdateAttribute', 250, {
		properties: { 'order.region': 'north' },
	});
	const ordersOut = await post(`/process-groups/${ingest.id}/output-ports`, { name: 'orders', position: { x: 0, y: 500 } });
	await connection(ingest.id, end(generate), end(tag), { selectedRelationships: ['success'] });
	await connection(ingest.id, end(tag), end(ordersOut, 'OUTPUT_PORT'), { selectedRelationships: ['success'] });

	const ordersIn = await post(`/process-groups/${deliver.id}/input-ports`, { name: 'in', position: { x: 0, y: 0 } });
	const slow = await processor(deliver.id, 'Slow enrich', 'org.apache.nifi.processors.standard.ExecuteStreamCommand', 250, {
		properties: { 'Command Path': 'sleep', 'Command Arguments': '1' },
		autoTerminatedRelationships: ['original', 'nonzero status'],
	});
	const audit = await processor(deliver.id, 'Audit log', 'org.apache.nifi.processors.standard.LogAttribute', 500, {
		autoTerminatedRelationships: ['success'],
	});
	await connection(deliver.id, end(ordersIn, 'INPUT_PORT'), end(slow), { name: 'to enrich', backPressureObjectThreshold: 50 });
	await connection(deliver.id, end(slow), end(audit), { selectedRelationships: ['output stream'] });
	await connection(root, end(ordersOut, 'OUTPUT_PORT'), end(ordersIn, 'INPUT_PORT'), { name: 'orders', backPressureObjectThreshold: 100 });

	const invalid = await processor(billing.id, 'Call billing API', 'org.apache.nifi.processors.standard.InvokeHTTP', 0, {});
	const tick = await processor(billing.id, 'Billing tick', 'org.apache.nifi.processors.standard.GenerateFlowFile', 250, {
		schedulingPeriod: '5 sec',
	});
	const failing = await processor(billing.id, 'Write invoice', 'org.apache.nifi.processors.standard.PutFile', 500, {
		properties: { Directory: '/proc/not-writable' },
		autoTerminatedRelationships: ['success', 'failure'],
	});
	await connection(billing.id, end(tick), end(failing), { selectedRelationships: ['success'] });

	for (const id of [ingest.id, deliver.id, billing.id]) {
		await http.put(`/flow/process-groups/${id}`, { id, state: 'RUNNING' });
	}

	const registry = await seedRegistry(http, root, post);
	return {
		ingestId: ingest.id, deliverId: deliver.id, billingId: billing.id,
		generateId: generate.id, slowId: slow.id, invalidId: invalid.id, failingId: failing.id, ...registry,
	};
}

/** Publishes a one-processor flow to the registry, then removes it from the canvas. */
async function seedRegistry(
	http: AxiosInstance,
	root: string,
	post: (path: string, component: object, query?: string) => Promise<Entity>
): Promise<Pick<SeededFlow, 'registryClientId' | 'bucketId' | 'flowId'>> {
	const version = (await http.get('/flow/about')).data.about.version as string;
	const isV2 = !version.startsWith('1.');
	const client = await post('/controller/registry-clients', isV2
		? {
			name: 'Shared registry',
			type: 'org.apache.nifi.registry.flow.NifiRegistryFlowRegistryClient',
			bundle: (await http.get('/controller/registry-types')).data.flowRegistryClientTypes.find((t: any) => t.type.endsWith('NifiRegistryFlowRegistryClient')).bundle,
			properties: { url: REGISTRY_URL_FROM_NIFI },
		}
		: { name: 'Shared registry', uri: REGISTRY_URL_FROM_NIFI });

	const bucketName = `shared-flows-${isV2 ? 'v2' : 'v1'}-${Date.now()}`;
	const bucket = (await axios.post(`${REGISTRY_URL}/nifi-registry-api/buckets`, { name: bucketName })).data;

	const source = await post(`/process-groups/${root}/process-groups`, { name: 'Audit trail', position: { x: 600, y: 400 } });
	const types = await bundles(http);
	const type = 'org.apache.nifi.processors.standard.LogMessage';
	const events = await post(`/process-groups/${source.id}/input-ports`, { name: 'events', position: { x: 0, y: 0 } });
	const log = await post(`/process-groups/${source.id}/processors`, {
		name: 'Log event', type, bundle: types(type), position: { x: 0, y: 200 }, config: { autoTerminatedRelationships: ['success'] },
	});
	await post(`/process-groups/${source.id}/connections`, {
		source: { id: events.id, groupId: source.id, type: 'INPUT_PORT' },
		destination: { id: log.id, groupId: source.id, type: 'PROCESSOR' },
	});

	const { processGroupRevision } = (await http.get(`/versions/process-groups/${source.id}`)).data;
	const committed = (await http.post(`/versions/process-groups/${source.id}`, {
		processGroupRevision,
		versionedFlow: {
			registryId: client.id, bucketId: bucket.identifier, flowName: 'audit-trail',
			description: 'Logs every event', comments: 'First version', action: 'COMMIT',
		},
	})).data;

	const flowId = committed.versionControlInformation.flowId as string;
	const current = (await http.get(`/process-groups/${source.id}`)).data;
	await http.delete(`/process-groups/${source.id}?version=${current.revision.version}`);
	return { registryClientId: client.id, bucketId: bucket.identifier, flowId };
}
