import type { NiFiClient } from '../nifi/client.js';
import { sleep } from '../nifi/client.js';
import { createConnection, createPort, createProcessGroup, importVersionedFlow, renameProcessGroup } from '../nifi/mutations.js';
import { getGroupFlow } from '../nifi/reads.js';
import { listBuckets, listFlows, listFlowVersions, listRegistryClients, type FlowVersion } from '../nifi/registry.js';
import { planConnection, type End } from './connect.js';
import { freePosition } from './layout.js';
import { ChangeError, describe, findComponent, type ComponentKind, type Found } from './resolve.js';
import { planState } from './state.js';
import type { Step, StepOf } from './steps.js';

/** What earlier steps of the same request created, by label. */
export type Created = ReadonlyMap<string, Found>;

export interface StepResult { readonly text: string; readonly created?: Found }

export interface PlannedStep {
	/** Shown to the person who approves. */
	readonly summary: string;
	readonly warnings: readonly string[];
	readonly label: string | null;
	/** Changes NiFi. Called only for an approved request. */
	run(created: Created): Promise<StepResult>;
}

const ALIAS = /^\$([a-z][a-z0-9_]*)$/i;

/**
 * Checks a request against the live flow and describes it. Reads only.
 *
 * Names are resolved to ids here, so what runs later is exactly what was approved, even
 * if a component with the same name appears in between.
 */
export async function planSteps(client: NiFiClient, steps: readonly Step[]): Promise<PlannedStep[]> {
	const planned: PlannedStep[] = [];
	const labels = new Map<string, string>();
	for (const [index, step] of steps.entries()) {
		try {
			planned.push(await planStep(client, step, labels));
		} catch (error) {
			if (!(error instanceof ChangeError) || steps.length === 1) throw error;
			throw new ChangeError(`Step ${index + 1}: ${error.message}`);
		}
		if ('as' in step && step.as) {
			if (labels.has(step.as)) throw new ChangeError(`Step ${index + 1}: the label “${step.as}” is used twice.`);
			labels.set(step.as, 'name' in step && step.name ? step.name : 'flow' in step ? step.flow : step.as);
		}
	}
	return planned;
}

function planStep(client: NiFiClient, step: Step, labels: ReadonlyMap<string, string>): Promise<PlannedStep> {
	switch (step.do) {
		case 'set_state': return planSetState(client, step, labels);
		case 'create_group': return planCreateGroup(client, step, labels);
		case 'import_flow': return planImport(client, step, labels);
		case 'create_port': return planCreatePort(client, step, labels);
		case 'connect': return planConnect(client, step, labels);
	}
}

/** A component that exists now, or one an earlier step will create. */
interface Target {
	readonly text: string;
	readonly known: Found | null;
	get(created: Created): Found;
}

async function target(client: NiFiClient, reference: string, kinds: readonly ComponentKind[], labels: ReadonlyMap<string, string>): Promise<Target> {
	const alias = ALIAS.exec(reference.trim())?.[1];
	if (!alias) {
		const found = await findComponent(client, reference, kinds);
		return { text: describe(found), known: found, get: () => found };
	}
	const name = labels.get(alias);
	if (name === undefined) throw new ChangeError(`No earlier step creates “$${alias}”.`);
	return {
		text: `the new “${name}”`,
		known: null,
		get(created) {
			const found = created.get(alias);
			if (!found) throw new ChangeError(`“$${alias}” was not created.`);
			return found;
		},
	};
}

async function planSetState(client: NiFiClient, step: StepOf<'set_state'>, labels: ReadonlyMap<string, string>): Promise<PlannedStep> {
	const component = await target(client, step.component, ['PROCESSOR', 'PROCESS_GROUP', 'INPUT_PORT', 'OUTPUT_PORT', 'CONTROLLER_SERVICE'], labels);
	if (component.known) {
		const plan = await planState(client, component.known, step.action);
		return { ...plan, label: null, run: async () => ({ text: await plan.run() }) };
	}
	const verb = `${step.action[0]?.toUpperCase()}${step.action.slice(1)}`;
	return {
		summary: `${verb} ${component.text}`,
		warnings: [],
		label: null,
		run: async created => ({ text: await (await planState(client, component.get(created), step.action)).run() }),
	};
}

async function planCreateGroup(client: NiFiClient, step: StepOf<'create_group'>, labels: ReadonlyMap<string, string>): Promise<PlannedStep> {
	const parent = await target(client, step.parent, ['PROCESS_GROUP'], labels);
	const siblings = parent.known ? (await getGroupFlow(client, parent.known.id)).groups : [];
	const isTaken = siblings.some(group => group.name.toLowerCase() === step.name.toLowerCase());
	return {
		summary: `Create process group “${step.name}” in ${parent.text}`,
		warnings: isTaken ? [`There already is a group called “${step.name}” there.`] : [],
		label: step.as ?? null,
		async run(created) {
			const flow = await getGroupFlow(client, parent.get(created).id);
			const { id } = await createProcessGroup(client, flow.id, step.name, freePosition(flow, 'group'));
			return createdResult({ kind: 'PROCESS_GROUP', id, name: step.name, groupId: flow.id, groupPath: pathOf(flow) });
		},
	};
}

async function planCreatePort(client: NiFiClient, step: StepOf<'create_port'>, labels: ReadonlyMap<string, string>): Promise<PlannedStep> {
	const group = await target(client, step.group, ['PROCESS_GROUP'], labels);
	const kind = step.direction === 'input' ? 'INPUT_PORT' : 'OUTPUT_PORT';
	if (group.known) {
		const { ports } = await getGroupFlow(client, group.known.id);
		if (ports.some(port => port.kind === kind && port.name.toLowerCase() === step.name.toLowerCase())) {
			throw new ChangeError(`There already is an ${step.direction} port called “${step.name}” in ${describe(group.known)}.`);
		}
	}
	return {
		summary: `Create ${step.direction} port “${step.name}” in ${group.text}`,
		warnings: [],
		label: step.as ?? null,
		async run(created) {
			const flow = await getGroupFlow(client, group.get(created).id);
			const { id } = await createPort(client, kind, flow.id, step.name, freePosition(flow, 'port'));
			return createdResult({ kind, id, name: step.name, groupId: flow.id, groupPath: pathOf(flow) });
		},
	};
}

async function planImport(client: NiFiClient, step: StepOf<'import_flow'>, labels: ReadonlyMap<string, string>): Promise<PlannedStep> {
	const parent = await target(client, step.parent, ['PROCESS_GROUP'], labels);
	const source = await findFlow(client, step);
	const versions = await listFlowVersions(client, source.registryId, source.bucketId, source.flowId);
	const version = step.version === undefined ? versions[0]?.version : versions.find(v => String(v.version) === String(step.version))?.version;
	if (version === undefined) {
		const available = versions.map(v => v.version).join(', ') || 'none';
		throw new ChangeError(`Flow “${source.flowName}” has no version ${step.version ?? ''}. Available: ${available}.`);
	}
	return {
		summary: `Import “${source.flowName}” version ${version} from bucket “${source.bucketName}” into ${parent.text}${step.name ? ` as “${step.name}”` : ''}`,
		warnings: [],
		label: step.as ?? null,
		async run(created) {
			const flow = await getGroupFlow(client, parent.get(created).id);
			const reference = { registryId: source.registryId, bucketId: source.bucketId, flowId: source.flowId, version };
			const { id } = await importVersionedFlow(client, flow.id, reference, freePosition(flow, 'group'));
			if (step.name) await renameProcessGroup(client, id, step.name);
			const imported = await getGroupFlow(client, id);
			const ports = imported.ports.map(port => `${port.kind === 'INPUT_PORT' ? 'input' : 'output'} port “${port.name}”`);
			const result = createdResult({ kind: 'PROCESS_GROUP', id, name: imported.name, groupId: flow.id, groupPath: pathOf(flow) });
			return { ...result, text: `${result.text}. It has ${imported.processors.length} ${imported.processors.length === 1 ? 'processor' : 'processors'} at its top level${ports.length > 0 ? ` and ${ports.join(', ')}` : ''}. Nothing in it is running yet.` };
		},
	};
}

interface FlowSource {
	readonly registryId: string; readonly bucketId: string; readonly bucketName: string;
	readonly flowId: string; readonly flowName: string; readonly version?: FlowVersion;
}

async function findFlow(client: NiFiClient, step: StepOf<'import_flow'>): Promise<FlowSource> {
	const matches = (wanted: string | undefined) => (item: { readonly id: string; readonly name: string }): boolean =>
		wanted === undefined || item.id === wanted || item.name.toLowerCase() === wanted.toLowerCase();

	const registries = (await listRegistryClients(client)).filter(matches(step.registry));
	if (registries.length === 0) throw new ChangeError(step.registry ? `There is no registry client called “${step.registry}”.` : 'No NiFi Registry is connected to this NiFi.');

	const buckets = (await Promise.all(registries.map(async registry =>
		(await listBuckets(client, registry.id)).map(bucket => ({ ...bucket, registryId: registry.id }))
	))).flat();
	const chosen = buckets.filter(matches(step.bucket));
	if (chosen.length === 0) {
		throw new ChangeError(step.bucket
			? `There is no bucket called “${step.bucket}”. Buckets: ${buckets.map(b => `“${b.name}”`).join(', ') || 'none'}.`
			: 'The registry has no buckets this NiFi user can see.');
	}

	const flows = (await Promise.all(chosen.map(async bucket =>
		(await listFlows(client, bucket.registryId, bucket.id)).map(flow => ({
			registryId: bucket.registryId, bucketId: bucket.id, bucketName: bucket.name, flowId: flow.id, flowName: flow.name,
		}))
	))).flat();
	const found = flows.filter(flow => matches(step.flow)({ id: flow.flowId, name: flow.flowName }));
	const [first, ...others] = found;
	if (!first) throw new ChangeError(`There is no flow called “${step.flow}”. Flows: ${flows.map(f => `“${f.flowName}”`).join(', ') || 'none'}.`);
	if (others.length > 0) {
		throw new ChangeError(`Several buckets have a flow called “${step.flow}”. Set bucket to one of: ${found.map(f => `“${f.bucketName}”`).join(', ')}.`);
	}
	return first;
}

async function planConnect(client: NiFiClient, step: StepOf<'connect'>, labels: ReadonlyMap<string, string>): Promise<PlannedStep> {
	const kinds: readonly ComponentKind[] = ['PROCESSOR', 'PROCESS_GROUP', 'INPUT_PORT', 'OUTPUT_PORT', 'FUNNEL'];
	const from = await target(client, step.from, kinds, labels);
	const to = await target(client, step.to, kinds, labels);
	// With both ends known, problems surface now instead of after the approval.
	const preview = from.known && to.known ? await planConnection(client, from.known, to.known, step) : null;
	const via = preview?.relationships.length ? ` for ${preview.relationships.map(r => `“${r}”`).join(', ')}` : '';
	return {
		summary: `Connect ${preview?.source.label ?? from.text} to ${preview?.destination.label ?? to.text}${via}`,
		warnings: preview?.warnings ?? [],
		label: null,
		async run(created) {
			const plan = await planConnection(client, from.get(created), to.get(created), step);
			const source = await ensurePort(client, plan.source);
			const destination = await ensurePort(client, plan.destination);
			const { id } = await createConnection(client, plan.source.canvasId, source, destination, plan.relationships);
			const relationships = plan.relationships.length > 0 ? ` (${plan.relationships.join(', ')})` : '';
			return { text: `Connected ${plan.source.label} to ${plan.destination.label}${relationships}, id ${id}` };
		},
	};
}

const PORT_READY_ATTEMPTS = 5;
const PORT_READY_WAIT_MS = 200;

async function ensurePort(client: NiFiClient, { end, newPort }: End) {
	if (end) return end;
	if (!newPort) throw new ChangeError('The connection has no end.');
	const flow = await getGroupFlow(client, newPort.groupId);
	const { id } = await createPort(client, newPort.kind, newPort.groupId, newPort.name, freePosition(flow, 'port'));
	// On a cluster the port can take a moment to reach every node.
	for (let attempt = 0; attempt < PORT_READY_ATTEMPTS; attempt++) {
		if ((await getGroupFlow(client, newPort.groupId)).ports.some(port => port.id === id)) break;
		await sleep(PORT_READY_WAIT_MS);
	}
	return { id, groupId: newPort.groupId, type: newPort.kind };
}

function pathOf(flow: { readonly path: ReadonlyArray<{ readonly name: string }> }): string {
	return flow.path.map(crumb => crumb.name).join(' / ');
}

function createdResult(created: Found): StepResult {
	return { text: `Created ${describe(created)}, id ${created.id}`, created };
}
