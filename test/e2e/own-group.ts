/**
 * A process group of its own for each run, so the suite works on a canvas somebody else uses as well,
 * and leaves nothing behind. Raw REST calls on purpose, like `seed.ts`.
 */
import axios, { type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import { connect, REGISTRY_URL, seedFlow, waitUntilReady, type SeededFlow, type Target } from './seed.js';

export interface OwnGroup {
	readonly http: AxiosInstance;
	readonly id: string;
	readonly name: string;
	readonly startedAt: number;
	readonly registryName: string;
	readonly seeded: SeededFlow;
	/** Stops and deletes everything this run created. */
	remove(): Promise<void>;
}

const POLL_MS = 500;
const PATIENCE_MS = 60_000;

/** Waits for a value that is there, which NiFi often needs a moment for. */
export async function eventually<T>(what: string, look: () => Promise<T | null | undefined | false>, timeoutMs = PATIENCE_MS): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const found = await look();
		if (found) return found;
		if (Date.now() >= deadline) throw new Error(`Waited ${timeoutMs / 1000} s in vain: ${what}`);
		await new Promise(resolve => setTimeout(resolve, POLL_MS));
	}
}

export async function openOwnGroup(target: Target): Promise<OwnGroup> {
	const http = await waitUntilReady(target);
	const startedAt = Date.now();
	const name = `e2e ${target.name} ${startedAt}`;
	const registryName = `Registry of ${name}`;
	const root = (await http.get('/flow/process-groups/root')).data.processGroupFlow.id as string;
	const { id } = (await http.post(`/process-groups/${root}/process-groups`, { revision: { version: 0 }, component: { name, position: { x: 3000, y: 0 } } })).data as { id: string };
	const remove = async (): Promise<void> => {
		await removeGroup(http, id);
		await removeRegistryClient(http, registryName);
	};
	try {
		const seeded = await seedFlow(await connectInside(target, id, registryName));
		return {
			http, id, name, startedAt, registryName, seeded,
			async remove() {
				await remove();
				await removeBucket(seeded.bucketId);
			},
		};
	} catch (error) {
		await remove();
		throw error;
	}
}

/** For `seedFlow`, which builds on the top level: takes the own group for it, and names the registry client after it. */
async function connectInside(target: Target, groupId: string, registryName: string): Promise<AxiosInstance> {
	const http = await connect(target);
	http.interceptors.request.use((request: InternalAxiosRequestConfig) => {
		if (request.url === '/flow/process-groups/root') return { ...request, url: `/flow/process-groups/${groupId}` };
		if (request.url !== '/controller/registry-clients') return request;
		return { ...request, data: { ...request.data, component: { ...request.data.component, name: registryName } } };
	});
	return http;
}

async function removeGroup(http: AxiosInstance, id: string): Promise<void> {
	await http.put(`/flow/process-groups/${id}`, { id, state: 'STOPPED' });
	await eventually('the last tasks have ended', async () => {
		const { status } = (await http.get(`/process-groups/${id}`)).data;
		return status.aggregateSnapshot.activeThreadCount === 0;
	});
	const requests = `/process-groups/${id}/empty-all-connections-requests`;
	const { dropRequest } = (await http.post(requests)).data;
	await eventually('the queues are empty', async () => (await http.get(`${requests}/${dropRequest.id}`)).data.dropRequest.finished as boolean);
	await http.delete(`${requests}/${dropRequest.id}`);
	const { revision } = (await http.get(`/process-groups/${id}`)).data;
	await http.delete(`/process-groups/${id}?version=${revision.version}`);
}

async function removeRegistryClient(http: AxiosInstance, name: string): Promise<void> {
	const { registries } = (await http.get('/flow/registries')).data as { registries: ReadonlyArray<{ id: string; revision: { version: number }; component?: { name: string }; registry?: { name: string } }> };
	const own = registries.find(client => (client.component ?? client.registry)?.name === name);
	if (own) await http.delete(`/controller/registry-clients/${own.id}?version=${own.revision.version}`);
}

async function removeBucket(id: string): Promise<void> {
	const url = `${REGISTRY_URL}/nifi-registry-api/buckets/${id}`;
	const { revision } = (await axios.get(url)).data as { revision?: { version: number } };
	await axios.delete(url, { params: { version: revision?.version ?? 0 } });
}
