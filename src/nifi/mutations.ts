/**
 * Every call here changes NiFi. Only `src/changes/` may import this file, so that no
 * change happens without an approved request (ADR-0001).
 */
import { randomUUID } from 'node:crypto';
import type { NiFiClient } from './client.js';
import type { ConnectableType, Point } from './model.js';
import type { FlowVersion } from './registry.js';

export type RunState = 'RUNNING' | 'STOPPED' | 'DISABLED';
export type RunnableKind = 'PROCESSOR' | 'INPUT_PORT' | 'OUTPUT_PORT';

const RESOURCE: Readonly<Record<RunnableKind, string>> = {
	PROCESSOR: 'processors',
	INPUT_PORT: 'input-ports',
	OUTPUT_PORT: 'output-ports',
};

const CLIENT_ID = randomUUID();
const NEW_REVISION = { version: 0, clientId: CLIENT_ID };

interface RevisionedEntity { readonly id?: string; readonly revision?: { readonly version?: number } }
export interface Created { readonly id: string }

/** NiFi rejects a change that does not carry the latest revision, so it is read right before. */
async function currentRevision(client: NiFiClient, path: string): Promise<object> {
	const { revision } = await client.get<RevisionedEntity>(path);
	return { version: revision?.version ?? 0, clientId: CLIENT_ID };
}

async function create(client: NiFiClient, path: string, component: object, query?: Readonly<Record<string, string>>): Promise<Created> {
	const { id = '' } = await client.post<RevisionedEntity>(path, { revision: NEW_REVISION, component }, query && { query });
	return { id };
}

export async function setComponentState(client: NiFiClient, kind: RunnableKind, id: string, state: RunState): Promise<void> {
	const path = `/${RESOURCE[kind]}/${id}`;
	await client.put(`${path}/run-status`, { revision: await currentRevision(client, path), state });
}

/** Applies to everything inside the group, at every level. NiFi skips what cannot change. */
export async function setGroupState(client: NiFiClient, groupId: string, state: RunState | 'ENABLED'): Promise<void> {
	await client.put(`/flow/process-groups/${groupId}`, { id: groupId, state });
}

export async function setServiceState(client: NiFiClient, id: string, state: 'ENABLED' | 'DISABLED'): Promise<void> {
	const path = `/controller-services/${id}`;
	await client.put(`${path}/run-status`, { revision: await currentRevision(client, path), state });
}

export function createProcessGroup(client: NiFiClient, parentId: string, name: string, position: Point): Promise<Created> {
	return create(client, `/process-groups/${parentId}/process-groups`, { name, position });
}

export function createPort(client: NiFiClient, kind: 'INPUT_PORT' | 'OUTPUT_PORT', groupId: string, name: string, position: Point): Promise<Created> {
	return create(client, `/process-groups/${groupId}/${RESOURCE[kind]}`, { name, position });
}

export interface FlowReference { readonly registryId: string; readonly bucketId: string; readonly flowId: string; readonly version: FlowVersion }

export function importVersionedFlow(client: NiFiClient, parentId: string, flow: FlowReference, position: Point): Promise<Created> {
	return create(
		client,
		`/process-groups/${parentId}/process-groups`,
		{ position, versionControlInformation: flow },
		// Never overwrite parameter values that already exist on this NiFi.
		{ parameterContextHandlingStrategy: 'KEEP_EXISTING' }
	);
}

export async function renameProcessGroup(client: NiFiClient, id: string, name: string): Promise<void> {
	const path = `/process-groups/${id}`;
	await client.put(path, { revision: await currentRevision(client, path), component: { id, name } });
}

export interface ConnectionEnd { readonly id: string; readonly groupId: string; readonly type: ConnectableType }

export function createConnection(
	client: NiFiClient,
	groupId: string,
	source: ConnectionEnd,
	destination: ConnectionEnd,
	relationships: readonly string[],
	bends: readonly Point[] = []
): Promise<Created> {
	return create(client, `/process-groups/${groupId}/connections`, {
		source,
		destination,
		...(relationships.length > 0 && { selectedRelationships: relationships }),
		...(bends.length > 0 && { bends }),
	});
}
