/** The endpoints of the fake NiFi. */
import { groupEntity, groupFlowEntity, portEntity, processorEntity, searchResults, serviceEntity, connectionEntity } from './fake-entities.js';
import type { FakeFlow, FakeGroup, PortKind, RunState } from './fake-flow.js';
import { at, HttpReply, json, textAt, type FakeRequest } from './fake-http.js';
import type { createFakeProvenance, FakeNode } from './fake-provenance.js';
import type { createFakeRegistry } from './fake-registry.js';

export interface Route { readonly method: string; readonly path: RegExp; readonly reply: (request: FakeRequest, ...ids: string[]) => HttpReply }

export interface RouteContext {
	readonly version: string;
	readonly timezone: string;
	readonly nodes: readonly FakeNode[];
	readonly connectedNodes: number;
	readonly searchFindsServices: boolean;
	readonly flow: FakeFlow;
	readonly registry: ReturnType<typeof createFakeRegistry>;
	readonly provenance: ReturnType<typeof createFakeProvenance>;
	readonly histories: ReadonlyMap<string, object>;
	readonly bulletins: () => ReadonlyArray<{ readonly sourceId: string; readonly groupId?: string }>;
	readonly nextId: () => string;
}

const PORT_PATHS = { 'input-ports': 'INPUT_PORT', 'output-ports': 'OUTPUT_PORT' } as const satisfies Record<string, PortKind>;

export function createRoutes(context: RouteContext): readonly Route[] {
	const { flow, registry, provenance } = context;
	const get = (path: RegExp, reply: Route['reply']): Route => ({ method: 'GET', path, reply });
	const post = (path: RegExp, reply: Route['reply']): Route => ({ method: 'POST', path, reply });
	const put = (path: RegExp, reply: Route['reply']): Route => ({ method: 'PUT', path, reply });
	const group = (id: string): FakeGroup => flow.find(flow.groups, id === 'root' ? flow.rootId : id, 'process group');

	return [
		get(/^\/flow\/about$/, () => json({ about: { title: 'NiFi', version: context.version, timezone: context.timezone } })),
		get(/^\/flow\/cluster\/summary$/, () => json({
			clusterSummary: { clustered: context.nodes.length > 0, connectedToCluster: context.nodes.length > 0, connectedNodeCount: context.connectedNodes, totalNodeCount: context.nodes.length },
		})),
		get(/^\/flow\/status$/, () => {
			const { status, runningCount, stoppedCount, invalidCount, disabledCount } = groupEntity(flow, group('root'));
			return json({ controllerStatus: { activeThreadCount: 3, ...status.aggregateSnapshot, runningCount, stoppedCount, invalidCount, disabledCount } });
		}),
		get(/^\/flow\/process-groups\/([^/]+)$/, (_, id = '') => json(groupFlowEntity(flow, group(id)))),
		get(/^\/flow\/process-groups\/([^/]+)\/controller-services$/, (request, id = '') => {
			const scope = new Set([
				group(id).id,
				...(request.query.includeAncestorGroups === 'true' ? ancestors(flow, group(id)) : []),
				...(request.query.includeDescendantGroups === 'true' ? flow.subtree(group(id).id) : []),
			]);
			return json({ controllerServices: [...flow.services.values()].filter(service => scope.has(service.groupId)).map(service => serviceEntity(flow, service)) });
		}),
		get(/^\/flow\/processors\/([^/]+)\/status\/history$/, (_, id = '') => {
			const processor = flow.find(flow.processors, id, 'processor');
			if (!processor.readable) throw new HttpReply(403, `Unable to view Processor with ID ${id}. Contact the system administrator.`);
			return json({ statusHistory: { aggregateSnapshots: [], nodeSnapshots: [], ...context.histories.get(id) }, canRead: true });
		}),
		get(/^\/flow\/bulletin-board$/, ({ query }) => {
			const found = context.bulletins().filter(b => (!query.groupId || b.groupId === query.groupId) && (!query.sourceId || b.sourceId === query.sourceId));
			return json({ bulletinBoard: { bulletins: found.slice(-Number(query.limit ?? 1000)) } });
		}),
		get(/^\/flow\/search-results$/, ({ query }) => json(searchResults(flow, query.q ?? '', context.searchFindsServices))),

		get(/^\/flow\/registries$/, () => registry.listClients()),
		get(/^\/flow\/registries\/([^/]+)\/buckets$/, (_, client = '') => registry.listBuckets(client)),
		get(/^\/flow\/registries\/([^/]+)\/buckets\/([^/]+)\/flows$/, (_, client = '', bucket = '') => registry.listFlows(client, bucket)),
		get(/^\/flow\/registries\/([^/]+)\/buckets\/([^/]+)\/flows\/([^/]+)\/versions$/, (_, client = '', bucket = '', id = '') => registry.listVersions(client, bucket, id)),

		post(/^\/provenance$/, request => provenance.submit(request)),
		get(/^\/provenance\/([^/]+)$/, (request, id = '') => provenance.read(id, request)),
		{ method: 'DELETE', path: /^\/provenance\/([^/]+)$/, reply: (_, id = '') => provenance.remove(id) },

		...changeRoutes(context, { get, post, put, group }),
	];
}

interface Helpers {
	readonly get: (path: RegExp, reply: Route['reply']) => Route;
	readonly post: (path: RegExp, reply: Route['reply']) => Route;
	readonly put: (path: RegExp, reply: Route['reply']) => Route;
	readonly group: (id: string) => FakeGroup;
}

function changeRoutes({ flow, registry }: RouteContext, { get, post, put, group }: Helpers): readonly Route[] {
	const port = (id: string) => flow.find(flow.ports, id, 'port');

	return [
		get(/^\/processors\/([^/]+)$/, (_, id = '') => {
			const processor = flow.find(flow.processors, id, 'processor');
			const isFinishing = processor.state !== 'RUNNING' && processor.readsUntilIdle > 0;
			if (isFinishing) flow.processors.set(id, { ...processor, readsUntilIdle: processor.readsUntilIdle - 1 });
			return json(processorEntity(isFinishing ? { ...processor, snapshot: { ...processor.snapshot, activeThreadCount: 1 } } : processor));
		}),
		put(/^\/processors\/([^/]+)\/run-status$/, (request, id = '') => {
			const processor = flow.find(flow.processors, id, 'processor');
			checkRevision(request, processor);
			flow.setRunState(processor, textAt(request.body, 'state') as RunState);
			return json(processorEntity(flow.find(flow.processors, id, 'processor')));
		}),
		get(/^\/(?:input|output)-ports\/([^/]+)$/, (_, id = '') => json(portEntity(port(id)))),
		put(/^\/(?:input|output)-ports\/([^/]+)\/run-status$/, (request, id = '') => {
			checkRevision(request, port(id));
			flow.setRunState(port(id), textAt(request.body, 'state') as RunState);
			return json(portEntity(port(id)));
		}),
		get(/^\/controller-services\/([^/]+)$/, (_, id = '') => json(serviceEntity(flow, flow.find(flow.services, id, 'controller service')))),
		put(/^\/controller-services\/([^/]+)\/run-status$/, (request, id = '') => {
			checkRevision(request, flow.find(flow.services, id, 'controller service'));
			return json(serviceEntity(flow, flow.updateService(id, { state: textAt(request.body, 'state') === 'ENABLED' ? 'ENABLED' : 'DISABLED' })));
		}),

		get(/^\/process-groups\/([^/]+)$/, (_, id = '') => json(groupEntity(flow, group(id)))),
		put(/^\/process-groups\/([^/]+)$/, (request, id = '') => {
			checkRevision(request, group(id));
			return json(groupEntity(flow, flow.renameGroup(group(id).id, textAt(request.body, 'component', 'name') ?? '')));
		}),
		put(/^\/flow\/process-groups\/([^/]+)$/, (request, id = '') => {
			// Without names NiFi acts on everything, and what exactly that is differs between versions. So nobody should do that.
			const named = at(request.body, 'components') as Readonly<Record<string, object>> | undefined;
			if (!named) throw new HttpReply(400, 'The components have to be named.');
			const inside = new Set(flow.subtree(group(id).id));
			const state = textAt(request.body, 'state') as RunState | 'ENABLED';
			const items = Object.entries(named).map(([itemId, revision]) => {
				const item = flow.processors.get(itemId) ?? port(itemId);
				if (!inside.has(item.groupId)) throw new HttpReply(400, `${itemId} is not in this process group.`);
				if (!item.readable) throw new HttpReply(403, `Unable to operate ${itemId}.`);
				checkRevision({ ...request, body: { revision } }, item);
				return item;
			});
			for (const item of items) flow.setRunState(item, state === 'ENABLED' ? 'STOPPED' : state);
			return json({ id, state });
		}),
		post(/^\/process-groups\/([^/]+)\/process-groups$/, (request, parentId = '') => {
			const parent = group(parentId);
			const wanted = at(request.body, 'component', 'versionControlInformation');
			if (!wanted) return json(groupEntity(flow, flow.addGroup({ ...newComponent(request, parent.id) })), 201);
			return json(groupEntity(flow, importFlow(flow, registry, parent.id, request, wanted)), 201);
		}),
		post(/^\/process-groups\/([^/]+)\/(input-ports|output-ports)$/, (request, parentId = '', resource = '') => {
			const kind = PORT_PATHS[resource as keyof typeof PORT_PATHS];
			const created = newComponent(request, group(parentId).id);
			const isTaken = [...flow.ports.values()].some(p => p.groupId === created.groupId && p.kind === kind && p.name === created.name);
			if (isTaken) throw new HttpReply(409, `A port with name '${created.name}' already exists in this group.`);
			return json(portEntity(flow.addPort({ ...created, kind })), 201);
		}),
		post(/^\/process-groups\/([^/]+)\/connections$/, (request, parentId = '') => json(connectionEntity(flow, connect(flow, group(parentId).id, request)), 201)),
	];
}

function checkRevision(request: FakeRequest, item: { readonly id: string; readonly revision: number }): void {
	const given = at(request.body, 'revision', 'version');
	if (given === item.revision) return;
	throw new HttpReply(409, `[${String(given)}, ${textAt(request.body, 'revision', 'clientId')}, ${item.id}] is not the most up-to-date revision. This component appears to have been modified`);
}

function newComponent(request: FakeRequest, groupId: string): { readonly groupId: string; readonly name: string; readonly x: number; readonly y: number } {
	if (at(request.body, 'revision', 'version') !== 0) throw new HttpReply(400, 'A revision of 0 must be specified when creating a new component.');
	const name = textAt(request.body, 'component', 'name');
	if (!name) throw new HttpReply(400, 'The name of the component must be specified.');
	return { groupId, name, x: Number(at(request.body, 'component', 'position', 'x')), y: Number(at(request.body, 'component', 'position', 'y')) };
}

function importFlow(flow: FakeFlow, registry: RouteContext['registry'], parentId: string, request: FakeRequest, wanted: unknown): FakeGroup {
	if (at(request.body, 'revision', 'version') !== 0) throw new HttpReply(400, 'A revision of 0 must be specified when creating a new Process group.');
	const [client, bucket, id] = [textAt(wanted, 'registryId') ?? '', textAt(wanted, 'bucketId') ?? '', textAt(wanted, 'flowId') ?? ''];
	const source = registry.resolve(client, bucket, id, at(wanted, 'version') as number | string);
	const created = flow.addGroup({
		groupId: parentId, name: source.flow.name, x: Number(at(request.body, 'component', 'position', 'x')), y: Number(at(request.body, 'component', 'position', 'y')),
		versionControl: { flowName: source.flow.name, version: source.version.version, state: 'UP_TO_DATE' },
	});
	for (const name of source.version.processors ?? []) flow.addProcessor({ groupId: created.id, name });
	for (const name of source.version.inputPorts ?? []) flow.addPort({ groupId: created.id, name, kind: 'INPUT_PORT' });
	for (const name of source.version.outputPorts ?? []) flow.addPort({ groupId: created.id, name, kind: 'OUTPUT_PORT' });
	return created;
}

/** NiFi only draws an arrow on one canvas: in this group, or to a port of a group right inside it. */
function connect(flow: FakeFlow, groupId: string, request: FakeRequest) {
	const [sourceId, destinationId] = [textAt(request.body, 'component', 'source', 'id') ?? '', textAt(request.body, 'component', 'destination', 'id') ?? ''];
	const source = reachable(flow, groupId, sourceId, 'OUTPUT_PORT');
	reachable(flow, groupId, destinationId, 'INPUT_PORT');
	const relationships = at(request.body, 'component', 'selectedRelationships');
	const names = Array.isArray(relationships) ? relationships.map(String) : [];
	if (source.kind === 'PROCESSOR' && names.length === 0) throw new HttpReply(400, 'Relationship must be specified.');
	if (source.kind === 'PROCESSOR' && names.some(name => !source.relationships.some(r => r.name === name))) throw new HttpReply(400, 'Unknown relationship.');
	return flow.addConnection({ groupId, sourceId, destinationId, relationships: names });
}

function reachable(flow: FakeFlow, groupId: string, id: string, throughPort: PortKind) {
	const end = flow.endOf(id);
	if (!end) throw new HttpReply(404, `Unable to find component with id '${id}'.`);
	const isOnCanvas = end.groupId === groupId || (end.kind === throughPort && flow.groups.get(end.groupId)?.groupId === groupId);
	if (!isOnCanvas) throw new HttpReply(409, `${id} cannot be connected in this process group.`);
	return end;
}

function ancestors(flow: FakeFlow, group: FakeGroup): string[] {
	const parent = group.groupId ? flow.groups.get(group.groupId) : undefined;
	return parent ? [parent.id, ...ancestors(flow, parent)] : [];
}
