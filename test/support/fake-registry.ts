/** NiFi Registry as NiFi shows it: clients, buckets, flows and their versions. */
import { HttpReply, json } from './fake-http.js';

export interface FakeVersion {
	/** A number from a NiFi Registry, text from a Git repository (NiFi 2). */
	readonly version: number | string;
	readonly timestamp: number;
	readonly comments?: string;
	readonly processors?: readonly string[];
	readonly inputPorts?: readonly string[];
	readonly outputPorts?: readonly string[];
}
export interface FakeVersionedFlow { readonly id: string; readonly name: string; readonly description?: string; readonly versions: readonly FakeVersion[] }
export interface FakeBucket { readonly id: string; readonly name: string; readonly flows: readonly FakeVersionedFlow[] }
export interface FakeRegistryClient { readonly id: string; readonly name: string; readonly buckets: readonly FakeBucket[] }

export function createFakeRegistry(majorVersion: number) {
	let clients: readonly FakeRegistryClient[] = [];

	const client = (id: string): FakeRegistryClient => found(clients.find(c => c.id === id), `registry client with id '${id}'`);
	const bucket = (clientId: string, id: string): FakeBucket => found(client(clientId).buckets.find(b => b.id === id), `bucket '${id}'`);
	const flow = (clientId: string, bucketId: string, id: string): FakeVersionedFlow =>
		found(bucket(clientId, bucketId).flows.find(f => f.id === id), `flow '${id}'`);

	return {
		set: (next: readonly FakeRegistryClient[]): void => { clients = next; },
		/** The flow version an import names. */
		resolve(clientId: string, bucketId: string, flowId: string, version: number | string): { readonly flow: FakeVersionedFlow; readonly version: FakeVersion } {
			const wanted = flow(clientId, bucketId, flowId);
			return { flow: wanted, version: found(wanted.versions.find(v => v.version === version), `version '${version}'`) };
		},

		listClients: (): HttpReply => json({
			registries: clients.map(({ id, name }) => {
				const body = { id, name, type: 'org.apache.nifi.registry.flow.NifiRegistryFlowRegistryClient' };
				// The key changed its name between the major versions.
				return { id, revision: { version: 1 }, permissions: { canRead: true, canWrite: true }, ...(majorVersion >= 2 ? { component: body } : { registry: body }) };
			}),
		}),
		listBuckets: (clientId: string): HttpReply => json({
			buckets: client(clientId).buckets.map(({ id, name }) => ({ id, bucket: { id, name, created: 1 }, permissions: { canRead: true, canWrite: true } })),
		}),
		listFlows: (clientId: string, bucketId: string): HttpReply => json({
			versionedFlows: bucket(clientId, bucketId).flows.map(f => ({
				versionedFlow: { registryId: clientId, bucketId, flowId: f.id, flowName: f.name, description: f.description },
			})),
		}),
		listVersions: (clientId: string, bucketId: string, flowId: string): HttpReply => json({
			versionedFlowSnapshotMetadataSet: flow(clientId, bucketId, flowId).versions.map(v => ({
				registryId: clientId,
				versionedFlowSnapshotMetadata: {
					bucketIdentifier: bucketId, flowIdentifier: flowId, version: v.version, timestamp: v.timestamp, author: 'anonymous', comments: v.comments ?? '',
				},
			})),
		}),
	};
}

function found<T>(item: T | undefined, what: string): T {
	if (item === undefined) throw new HttpReply(404, `Unable to find ${what}.`);
	return item;
}
