import { z } from 'zod';
import { findComponent, kindName, type ComponentKind } from '../changes/resolve.js';
import { componentReference } from '../changes/steps.js';
import type { NiFiClient } from '../nifi/client.js';
import { streamProvenance, type ProvenanceEvent } from '../nifi/provenance.js';
import { getBulletins, getBulletinsWithin, getCluster, getControllerServices, getFlowStatus, getGroupFlow, getInfo, getStatusHistory, searchFlow } from '../nifi/reads.js';
import { listBuckets, listFlows, listFlowVersions, listRegistryClients } from '../nifi/registry.js';
import { answer, READ_ONLY, type RegisterTools } from './context.js';
import { arrow, bulletinLine, bytes, eventLine, groupNames, groupOutline, historyTable, processorDetails } from './format.js';

const MAX_SEARCH_RESULTS = 50;
const HISTORY_POINTS = 30;

export const registerReadTools: RegisterTools = (server, { client }) => {
	server.registerTool('nifi_overview', {
		title: 'Overview of NiFi',
		description: 'Version, cluster, overall state and the process groups at the top level. A good first call.',
		inputSchema: {},
		annotations: READ_ONLY,
	}, () => answer(async () => {
		const [info, cluster, status, root] = await Promise.all([getInfo(client), getCluster(client), getFlowStatus(client), getGroupFlow(client, 'root')]);
		return [
			`NiFi ${info.version} at ${client.url}, ${cluster.clustered ? `cluster with ${cluster.connectedNodes} of ${cluster.totalNodes} nodes connected` : 'standalone'}`,
			`${status.running} running, ${status.stopped} stopped, ${status.invalid} invalid, ${status.disabled} disabled. ${status.queuedCount} FlowFiles queued (${bytes(status.queuedBytes)}), ${status.activeThreads} threads active.`,
			groupOutline(root),
		].join('\n\n');
	}));

	server.registerTool('nifi_find', {
		title: 'Find components',
		description: 'Searches names, ids, types, comments and property values of processors, groups, ports, connections and controller services.',
		inputSchema: { text: z.string().trim().min(1).max(200).describe('Part of a name, a type such as InvokeHTTP, a property value or an id.') },
		annotations: READ_ONLY,
	}, ({ text }) => answer(async () => {
		const hits = await searchFlow(client, text);
		if (hits.length === 0) return `Nothing matches “${text}”.`;
		const lines = hits.slice(0, MAX_SEARCH_RESULTS).map(hit =>
			`- ${hit.name || '(no name)'} · ${hit.kind.toLowerCase().replaceAll('_', ' ')}${hit.groupName ? ` in ${hit.groupName}` : ''} · ${hit.matches.slice(0, 2).join('; ')} · id ${hit.id}`);
		return `${hits.length} results\n${lines.join('\n')}${hits.length > MAX_SEARCH_RESULTS ? '\n- and more, narrow the search' : ''}`;
	}));

	server.registerTool('nifi_show_group', {
		title: 'Show a process group',
		description: 'Everything directly inside one process group: its groups, processors, ports, and the connections between them with their queues.',
		inputSchema: { group: componentReference.default('root') },
		annotations: READ_ONLY,
	}, ({ group }) => answer(async () => groupOutline(await getGroupFlow(client, (await findComponent(client, group, ['PROCESS_GROUP'])).id))));

	server.registerTool('nifi_show_component', {
		title: 'Show a component',
		description: 'Details of one processor, port or controller service: state, problems, settings, relationships and recent messages. Secret values are never shown.',
		inputSchema: { component: componentReference },
		annotations: READ_ONLY,
	}, ({ component }) => answer(() => showComponent(client, component)));

	server.registerTool('nifi_messages', {
		title: 'Recent messages',
		description: 'Bulletins: errors and warnings NiFi reported in the last five minutes, newest last. For one component or group, or for everything.',
		inputSchema: {
			component: componentReference.optional(),
			limit: z.number().int().min(1).max(200).default(50),
		},
		annotations: READ_ONLY,
	}, ({ component, limit }) => answer(async () => {
		const found = component ? await findComponent(client, component) : null;
		const isInnerGroup = found?.kind === 'PROCESS_GROUP' && found.groupId !== null;
		const bulletins = isInnerGroup
			? await getBulletinsWithin(client, found.id, limit)
			: await getBulletins(client, { limit, ...(found?.groupId && { sourceId: found.id }) });
		return bulletins.length === 0 ? 'No messages in the last five minutes.' : bulletins.map(bulletinLine).join('\n');
	}));

	server.registerTool('nifi_history', {
		title: 'History of a processor',
		description: 'Throughput and task times of one processor over time. Each row covers the five minutes before it.',
		inputSchema: { processor: componentReference },
		annotations: READ_ONLY,
	}, ({ processor }) => answer(async () => {
		const found = await findComponent(client, processor, ['PROCESSOR']);
		const { total } = await getStatusHistory(client, found.id);
		if (total.length === 0) return `NiFi has no history for “${found.name}” yet.`;
		const every = Math.ceil(total.length / HISTORY_POINTS);
		return historyTable(total.filter((_, i) => (total.length - 1 - i) % every === 0));
	}));

	server.registerTool('nifi_trace', {
		title: 'Trace FlowFiles',
		description: 'Provenance: what happened to FlowFiles, newest first. Give a FlowFile UUID to follow one, or a component to see what it handled.',
		inputSchema: {
			flowfile_uuid: z.uuid().optional(),
			component: componentReference.optional(),
			event_type: z.string().regex(/^[A-Z_]+$/).optional().describe('Such as SEND, RECEIVE, DROP, ROUTE, FORK, JOIN.'),
			hours: z.number().positive().max(24 * 365).optional().describe('Only look back this far.'),
			limit: z.number().int().min(1).max(500).default(50),
			attributes: z.boolean().default(false).describe('Include the FlowFile attributes. They can be long.'),
		},
		annotations: READ_ONLY,
	}, input => answer(async () => {
		const found = input.component ? await findComponent(client, input.component, ['PROCESSOR', 'INPUT_PORT', 'OUTPUT_PORT']) : null;
		const events: ProvenanceEvent[] = [];
		const missing: string[] = [];
		for await (const page of streamProvenance(client, {
			maxResults: input.limit,
			...(found && { componentId: found.id }),
			...(input.flowfile_uuid && { flowFileUuid: input.flowfile_uuid }),
			...(input.event_type && { eventType: input.event_type }),
			...(input.hours && { since: Date.now() - input.hours * 3_600_000 }),
		}, { onIncomplete: reason => missing.push(reason) })) events.push(...page);
		if (events.length === 0) return 'No matching events. NiFi keeps provenance only for a limited time.';
		const lines = events.map(event => `${eventLine(event)}${input.attributes ? `\n  ${event.attributes.map(a => `${a.name}=${a.value}`).join(', ')}` : ''}`);
		return [...missing.map(reason => `Incomplete, some cluster nodes did not answer: ${reason}`), ...lines].join('\n');
	}));

	server.registerTool('nifi_list_services', {
		title: 'List controller services',
		description: 'Controller services available in a process group, with their state, problems and the components that use them.',
		inputSchema: { group: componentReference.default('root') },
		annotations: READ_ONLY,
	}, ({ group }) => answer(async () => {
		const found = await findComponent(client, group, ['PROCESS_GROUP']);
		const services = await getControllerServices(client, found.id, { includeAncestors: true, includeDescendants: true });
		if (services.length === 0) return 'There are no controller services here.';
		return services.map(s => `- ${s.name} (${s.type}): ${s.state}${s.validationErrors.length > 0 ? `, problem: ${s.validationErrors[0]}` : ''}, used by ${s.usedBy.map(u => u.name).join(', ') || 'nothing'} · id ${s.id}`).join('\n');
	}));

	server.registerTool('nifi_browse_buckets', {
		title: 'Browse registry buckets',
		description: 'Buckets of the connected NiFi Registry and the versioned flows in them, which can be imported with nifi_import_flow.',
		inputSchema: {
			bucket: z.string().optional().describe('Only this bucket, by name or id.'),
			versions: z.boolean().default(false).describe('Also list every version of each flow.'),
		},
		annotations: READ_ONLY,
	}, ({ bucket, versions }) => answer(() => browseBuckets(client, bucket, versions)));
};

async function showComponent(client: NiFiClient, reference: string): Promise<string> {
	const kinds: readonly ComponentKind[] = ['PROCESSOR', 'INPUT_PORT', 'OUTPUT_PORT', 'CONTROLLER_SERVICE', 'PROCESS_GROUP'];
	const found = await findComponent(client, reference, kinds);
	if (found.kind === 'PROCESS_GROUP') return groupOutline(await getGroupFlow(client, found.id));
	if (found.kind === 'CONTROLLER_SERVICE') {
		const services = await getControllerServices(client, found.groupId ?? 'root', { includeAncestors: true, includeDescendants: false });
		const service = services.find(candidate => candidate.id === found.id);
		return service
			? `# ${service.name} (${service.type})\nid ${service.id}\n\nState: ${service.state}\n${service.validationErrors.map(e => `Problem: ${e}`).join('\n')}\nUsed by: ${service.usedBy.map(u => `${u.name} (${u.state.toLowerCase()})`).join(', ') || 'nothing'}`
			: `“${found.name}” can no longer be found.`;
	}
	const flow = await getGroupFlow(client, found.groupId ?? 'root');
	const processor = flow.processors.find(candidate => candidate.id === found.id);
	if (processor) return processorDetails(processor, found.groupPath, flow);

	const port = flow.ports.find(candidate => candidate.id === found.id);
	const connections = flow.connections.filter(c => c.source.id === found.id || c.destination.id === found.id);
	return [
		`# ${found.name} (${kindName(found.kind)})\nin ${found.groupPath} · id ${found.id}`,
		`Status: ${port?.status ?? 'Unknown'}`,
		...(port?.validationErrors ?? []).map(error => `Problem: ${error}`),
		...connections.map(c => arrow(c, groupNames(flow))),
	].join('\n');
}

async function browseBuckets(client: NiFiClient, wanted: string | undefined, withVersions: boolean): Promise<string> {
	const registries = await listRegistryClients(client);
	if (registries.length === 0) return 'No NiFi Registry is connected to this NiFi.';
	const parts = await Promise.all(registries.map(async registry => {
		const buckets = (await listBuckets(client, registry.id)).filter(b => !wanted || b.id === wanted || b.name.toLowerCase() === wanted.toLowerCase());
		const sections = await Promise.all(buckets.map(async bucket => {
			const flows = await listFlows(client, registry.id, bucket.id);
			const lines = await Promise.all(flows.map(async flow => {
				const versions = withVersions
					? (await listFlowVersions(client, registry.id, bucket.id, flow.id)).map(v => `\n    version ${v.version}, ${new Date(v.createdAt).toISOString().slice(0, 10)}, ${v.author}: ${v.comments}`).join('')
					: '';
				return `  - ${flow.name}${flow.description ? `: ${flow.description}` : ''}${versions}`;
			}));
			return `- bucket ${bucket.name}\n${lines.join('\n') || '  (empty)'}`;
		}));
		return `Registry ${registry.name}\n${sections.join('\n') || (wanted ? `- no bucket called “${wanted}”` : '- no buckets')}`;
	}));
	return parts.join('\n\n');
}
