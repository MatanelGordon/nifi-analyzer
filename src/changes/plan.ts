import type { NiFiClient } from '../nifi/client.js';
import { sleep } from '../nifi/client.js';
import { describeError } from '../nifi/errors.js';
import { createConnection, createPort, createProcessGroup, importVersionedFlow, renameProcessGroup } from '../nifi/mutations.js';
import { getGroupFlow } from '../nifi/reads.js';
import { listBuckets, listFlows, listFlowVersions, listRegistryClients, type FlowVersion } from '../nifi/registry.js';
import { findEnd, planConnection, relationshipsOf, type End, type Side } from './connect.js';
import { bendsFor, freePosition } from './layout.js';
import { ChangeError, describe, findComponent, type ComponentKind, type Found } from './resolve.js';
import { capitalize, fingerprint, planState, StateError, type Action, type StatePlan } from './state.js';
import type { Step, StepOf } from './steps.js';

/** What earlier steps of the same request created, by label. */
export type Created = ReadonlyMap<string, Found>;

export interface StepResult { readonly text: string; readonly created?: Found }

export interface PlannedStep {
	/** Shown to the person who approves. */
	readonly summary: string;
	readonly warnings: readonly string[];
	readonly label: string | null;
	/** Fails when the step would no longer do what the summary says. Reads only, and runs before any step does. */
	readonly verify?: () => Promise<void>;
	/** Changes NiFi. Called only for an approved request. */
	run(created: Created): Promise<StepResult>;
}

const ALIAS = /^\$([a-z][a-z0-9_]*)$/i;

/**
 * Checks a request against the live flow and describes it. Reads only.
 *
 * Names are resolved to ids here, so what runs later is what was approved, even if a component
 * with the same name appears in between. `verify` finds out when the component itself changed.
 */
export async function planSteps(client: NiFiClient, steps: readonly Step[]): Promise<PlannedStep[]> {
	const planned: PlannedStep[] = [];
	const labels = new Map<string, string>();
	for (const [index, step] of steps.entries()) {
		try {
			planned.push(await planStep(client, step, { labels, earlier: steps.slice(0, index) }));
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

/** The steps before this one. They have not run yet, so the live flow does not show what they will do. */
interface Before {
	/** Names of what they create, by label. */
	readonly labels: ReadonlyMap<string, string>;
	readonly earlier: readonly Step[];
}

function planStep(client: NiFiClient, step: Step, before: Before): Promise<PlannedStep> {
	switch (step.do) {
		case 'set_state': return planSetState(client, step, before);
		case 'create_group': return planCreateGroup(client, step, before.labels);
		case 'import_flow': return planImport(client, step, before.labels);
		case 'create_port': return planCreatePort(client, step, before.labels);
		case 'connect': return planConnect(client, step, before);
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

async function planSetState(client: NiFiClient, step: StepOf<'set_state'>, { labels, earlier }: Before): Promise<PlannedStep> {
	const component = await target(client, step.component, ['PROCESSOR', 'PROCESS_GROUP', 'INPUT_PORT', 'OUTPUT_PORT', 'CONTROLLER_SERVICE'], labels);
	const { known } = component;
	if (known) {
		const shown = await fingerprint(client, known, step.action);
		const plan = await planStateAfter(client, known, step.action, earlier);
		const alsoNew = known.kind === 'PROCESS_GROUP' && earlier.some(addsComponents) ? ['This includes what the steps before it add to the group.'] : [];
		return {
			...plan,
			warnings: [...plan.warnings, ...alsoNew],
			label: null,
			async verify() {
				if (await fingerprint(client, known, step.action) === shown) return;
				throw new ChangeError(`${capitalize(describe(known))} has changed since you were asked.`);
			},
			run: async () => ({ text: await plan.run() }),
		};
	}
	const isImported = earlier.some(other => other.do === 'import_flow' && `$${other.as}`.toLowerCase() === step.component.trim().toLowerCase());
	return {
		summary: `${capitalize(step.action)} ${isImported ? 'everything in ' : ''}${component.text}`,
		warnings: isImported ? ['What the flow contains is only known after the import.'] : [],
		label: null,
		run: async created => ({ text: await (await planState(client, component.get(created), step.action)).run() }),
	};
}

const addsComponents = (step: Step): boolean => step.do === 'import_flow' || step.do === 'create_port' || (step.do === 'connect' && step.create_missing_ports);

/**
 * A component often only gets ready through an earlier step: stop it and start it again, or
 * enable its service first. Then the check waits until it is this step's turn.
 */
async function planStateAfter(client: NiFiClient, component: Found, action: Action, earlier: readonly Step[]): Promise<StatePlan> {
	try {
		return await planState(client, component, action);
	} catch (error) {
		const mayChange = earlier.some(step => step.do === 'set_state' || step.do === 'connect');
		if (!(error instanceof StateError) || !mayChange) throw error;
		return {
			summary: `${capitalize(action)} ${component.kind === 'PROCESS_GROUP' ? 'everything in ' : ''}${describe(component)}`,
			warnings: [`This depends on the steps before it. Right now: ${error.message}`],
			run: async () => (await planState(client, component, action)).run(),
		};
	}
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
		summary: `Import “${source.flowName}” version ${version} from bucket “${source.bucketName}” of registry “${source.registryName}” into ${parent.text}${step.name ? ` as “${step.name}”` : ''}`,
		warnings: [],
		label: step.as ?? null,
		async run(created) {
			const flow = await getGroupFlow(client, parent.get(created).id);
			const reference = { registryId: source.registryId, bucketId: source.bucketId, flowId: source.flowId, version };
			const { id } = await importVersionedFlow(client, flow.id, reference, freePosition(flow, 'group'));
			// The flow is there by now, so failing here would invite importing it a second time.
			const renaming = step.name ? await renameProcessGroup(client, id, step.name).then(() => '', (error: unknown) => ` It could not be renamed to “${step.name}”: ${describeError(error)}`) : '';
			const imported = await getGroupFlow(client, id);
			const ports = imported.ports.map(port => `${port.kind === 'INPUT_PORT' ? 'input' : 'output'} port “${port.name}”`);
			const result = createdResult({ kind: 'PROCESS_GROUP', id, name: imported.name, groupId: flow.id, groupPath: pathOf(flow) });
			return { ...result, text: `${result.text}. It has ${imported.processors.length} ${imported.processors.length === 1 ? 'processor' : 'processors'} at its top level${ports.length > 0 ? ` and ${ports.join(', ')}` : ''}. Nothing in it is running yet.${renaming}` };
		},
	};
}

interface FlowSource {
	readonly registryId: string; readonly registryName: string; readonly bucketId: string; readonly bucketName: string;
	readonly flowId: string; readonly flowName: string; readonly version?: FlowVersion;
}

async function findFlow(client: NiFiClient, step: StepOf<'import_flow'>): Promise<FlowSource> {
	const matches = (wanted: string | undefined) => (item: { readonly id: string; readonly name: string }): boolean =>
		wanted === undefined || item.id === wanted || item.name.toLowerCase() === wanted.toLowerCase();

	const registries = (await listRegistryClients(client)).filter(matches(step.registry));
	if (registries.length === 0) throw new ChangeError(step.registry ? `There is no registry client called “${step.registry}”.` : 'No NiFi Registry is connected to this NiFi.');

	const buckets = (await Promise.all(registries.map(async registry =>
		(await listBuckets(client, registry.id)).map(bucket => ({ ...bucket, registryId: registry.id, registryName: registry.name }))
	))).flat();
	const chosen = buckets.filter(matches(step.bucket));
	if (chosen.length === 0) {
		throw new ChangeError(step.bucket
			? `There is no bucket called “${step.bucket}”. Buckets: ${buckets.map(b => `“${b.name}”`).join(', ') || 'none'}.`
			: 'The registry has no buckets this NiFi user can see.');
	}

	const flows = (await Promise.all(chosen.map(async bucket =>
		(await listFlows(client, bucket.registryId, bucket.id)).map(flow => ({
			registryId: bucket.registryId, registryName: bucket.registryName, bucketId: bucket.id, bucketName: bucket.name, flowId: flow.id, flowName: flow.name,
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

async function planConnect(client: NiFiClient, step: StepOf<'connect'>, { labels, earlier }: Before): Promise<PlannedStep> {
	const kinds: readonly ComponentKind[] = ['PROCESSOR', 'PROCESS_GROUP', 'INPUT_PORT', 'OUTPUT_PORT', 'FUNNEL'];
	const from = await target(client, step.from, kinds, labels);
	const to = await target(client, step.to, kinds, labels);
	const isOpen = (end: Target, portName: string | undefined): boolean => !end.known || mayUseNewPort(end.known, portName, earlier);
	const show = async (end: Target, side: Side, portName: string | undefined): Promise<Pick<End, 'label'> & { readonly canvasId: string | null }> => {
		if (end.known && !isOpen(end, portName)) return findEnd(client, end.known, side, portName, step.create_missing_ports);
		return { label: `${end.text}${portName ? ` (port “${portName}”${step.create_missing_ports ? ', created if it is missing' : ''})` : ''}`, canvasId: null };
	};
	// With both ends known, problems surface now instead of after the approval.
	const preview = from.known && to.known && !isOpen(from, step.from_port) && !isOpen(to, step.to_port) ? await planConnection(client, from.known, to.known, step) : null;
	const relationships = preview?.relationships ?? (from.known ? await relationshipsOf(client, from.known, step.relationships) : step.relationships ?? []);
	const source = preview?.source ?? await show(from, 'source', step.from_port);
	const destination = preview?.destination ?? await show(to, 'destination', step.to_port);
	// Many components share a name, so say where the arrow is drawn.
	const canvasId = source.canvasId ?? destination.canvasId;
	const place = canvasId ? ` in ${pathOf(await getGroupFlow(client, canvasId))}` : '';
	const via = relationships.length > 0 ? ` for ${relationships.map(r => `“${r}”`).join(', ')}` : '';
	return {
		summary: `Connect ${source.label} to ${destination.label}${via}${place}`,
		warnings: preview?.warnings ?? [],
		label: null,
		async run(created) {
			// What was approved is done as it was shown, also if the ports of a group changed since.
			const plan = preview ?? await planConnection(client, from.get(created), to.get(created), { ...step, relationships: [...relationships] });
			const source = await ensurePort(client, plan.source);
			const destination = await ensurePort(client, plan.destination);
			const bends = bendsFor(await getGroupFlow(client, plan.source.canvasId), source, destination);
			const { id } = await createConnection(client, plan.source.canvasId, source, destination, plan.relationships, bends);
			const chosen = plan.relationships.length > 0 ? ` (${plan.relationships.join(', ')})` : '';
			return { text: `Connected ${plan.source.label} to ${plan.destination.label}${chosen}, id ${id}` };
		},
	};
}

/** An earlier step creates a port this connection may be about, so the port cannot be found yet. */
function mayUseNewPort(end: Found, portName: string | undefined, earlier: readonly Step[]): boolean {
	return end.kind === 'PROCESS_GROUP'
		&& earlier.some(other => other.do === 'create_port' && (!portName || other.name.toLowerCase() === portName.toLowerCase()));
}

const PORT_READY_ATTEMPTS = 5;
const PORT_READY_WAIT_MS = 200;

async function ensurePort(client: NiFiClient, { end, newPort }: End) {
	if (end) return end;
	if (!newPort) throw new ChangeError('The connection has no end.');
	const flow = await getGroupFlow(client, newPort.groupId);
	const existing = flow.ports.find(port => port.kind === newPort.kind && port.name.toLowerCase() === newPort.name.toLowerCase());
	if (existing) return { id: existing.id, groupId: newPort.groupId, type: newPort.kind };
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
