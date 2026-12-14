import type { NiFiClient } from './client.js';

export interface RegistryClient { readonly id: string; readonly name: string; readonly type: string }
export interface Bucket { readonly id: string; readonly name: string }
export interface VersionedFlow { readonly id: string; readonly name: string; readonly description: string }
/** A number on NiFi 1.x and text on 2.x, where a registry can be a Git repository. */
export type FlowVersion = number | string;
export interface FlowVersionInfo { readonly version: FlowVersion; readonly createdAt: number; readonly author: string; readonly comments: string }

interface RegistryDto { readonly id?: string; readonly name?: string; readonly type?: string }

const segment = encodeURIComponent;

export async function listRegistryClients(client: NiFiClient): Promise<RegistryClient[]> {
	// NiFi 1.x calls the body `registry`, 2.x calls it `component`.
	const { registries = [] } = await client.get<{
		registries?: ReadonlyArray<{ id?: string; registry?: RegistryDto; component?: RegistryDto }>;
	}>('/flow/registries');
	return registries.map(entry => {
		const body = entry.registry ?? entry.component;
		return { id: entry.id ?? body?.id ?? '', name: body?.name ?? 'No permission to view', type: body?.type?.split('.').at(-1) ?? '' };
	});
}

export async function listBuckets(client: NiFiClient, registryId: string): Promise<Bucket[]> {
	const { buckets = [] } = await client.get<{ buckets?: ReadonlyArray<{ id?: string; bucket?: { id?: string; name?: string } }> }>(
		`/flow/registries/${segment(registryId)}/buckets`
	);
	return buckets.map(({ id, bucket }) => ({ id: bucket?.id ?? id ?? '', name: bucket?.name ?? 'No permission to view' }));
}

export async function listFlows(client: NiFiClient, registryId: string, bucketId: string): Promise<VersionedFlow[]> {
	const { versionedFlows = [] } = await client.get<{
		versionedFlows?: ReadonlyArray<{ versionedFlow?: { flowId?: string; flowName?: string; description?: string } }>;
	}>(`/flow/registries/${segment(registryId)}/buckets/${segment(bucketId)}/flows`);
	return versionedFlows.flatMap(({ versionedFlow: flow }) => flow?.flowId
		? [{ id: flow.flowId, name: flow.flowName ?? flow.flowId, description: flow.description ?? '' }]
		: []);
}

/** Newest first. */
export async function listFlowVersions(client: NiFiClient, registryId: string, bucketId: string, flowId: string): Promise<FlowVersionInfo[]> {
	const { versionedFlowSnapshotMetadataSet: entries = [] } = await client.get<{
		versionedFlowSnapshotMetadataSet?: ReadonlyArray<{
			versionedFlowSnapshotMetadata?: { version?: FlowVersion; timestamp?: number; author?: string; comments?: string };
		}>;
	}>(`/flow/registries/${segment(registryId)}/buckets/${segment(bucketId)}/flows/${segment(flowId)}/versions`);
	return entries
		.flatMap(({ versionedFlowSnapshotMetadata: meta }) => meta?.version === undefined
			? []
			: [{ version: meta.version, createdAt: meta.timestamp ?? 0, author: meta.author ?? '', comments: meta.comments ?? '' }])
		.sort((a, b) => b.createdAt - a.createdAt);
}
