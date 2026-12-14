import { sleep, type NiFiClient } from '../nifi/client.js';
import type { ProcessorEntityDto, PortEntityDto, GroupEntityDto } from '../nifi/dto.js';
import type { RunStatus } from '../nifi/model.js';
import { setComponentState, setGroupState, setServiceState, type RunnableKind, type RunState } from '../nifi/mutations.js';
import { toPort, toProcessGroup, toProcessor } from '../nifi/normalize.js';
import { ChangeError, describe, type Found } from './resolve.js';

export type Action = 'start' | 'stop' | 'enable' | 'disable';

/** Not possible in the state the component is in now. An earlier step of the same plan may change that. */
export class StateError extends ChangeError {}

export interface StatePlan {
	readonly summary: string;
	readonly warnings: readonly string[];
	run(): Promise<string>;
}

const SETTLE_TIMEOUT_MS = 15_000;
const SETTLE_INTERVAL_MS = 500;

/**
 * Changes whenever NiFi would do something else than what a person was shown: the component was
 * edited, started or stopped, or a group has another number of components to act on.
 */
export async function fingerprint(client: NiFiClient, component: Found, action: Action): Promise<string> {
	if (component.kind === 'PROCESS_GROUP') return String(affectedBy(action, await readGroup(client, component.id)));
	const { revision } = await client.get<{ revision?: { version?: number } }>(`/${PATHS[component.kind]}/${component.id}`);
	return String(revision?.version);
}

const PATHS: Readonly<Record<Exclude<Found['kind'], 'PROCESS_GROUP'>, string>> = {
	PROCESSOR: 'processors', INPUT_PORT: 'input-ports', OUTPUT_PORT: 'output-ports', CONTROLLER_SERVICE: 'controller-services', FUNNEL: 'funnels',
};

export function planState(client: NiFiClient, component: Found, action: Action): Promise<StatePlan> {
	switch (component.kind) {
		case 'PROCESS_GROUP': return planGroup(client, component, action);
		case 'CONTROLLER_SERVICE': return planService(client, component, action);
		case 'PROCESSOR': case 'INPUT_PORT': case 'OUTPUT_PORT': return planRunnable(client, component, component.kind, action);
		case 'FUNNEL': throw new ChangeError('A funnel has no state. It always passes FlowFiles on.');
	}
}

// --- Processors and ports ------------------------------------------------------

interface Runnable { readonly status: RunStatus; readonly problems: readonly string[]; readonly threads: number }

async function readRunnable(client: NiFiClient, kind: RunnableKind, id: string): Promise<Runnable> {
	if (kind === 'PROCESSOR') {
		const processor = toProcessor(await client.get<ProcessorEntityDto>(`/processors/${id}`), '');
		return { status: processor.status, problems: processor.validationErrors, threads: processor.throughput.activeThreads };
	}
	const port = toPort(await client.get<PortEntityDto>(`/${PATHS[kind]}/${id}`), kind, '');
	return { status: port.status, problems: port.validationErrors, threads: port.throughput.activeThreads };
}

async function planRunnable(client: NiFiClient, component: Found, kind: RunnableKind, action: Action): Promise<StatePlan> {
	const { status, problems } = await readRunnable(client, kind, component.id);
	const text = describe(component);
	const set = async (state: RunState, until: (now: Runnable) => boolean): Promise<string> => {
		await setComponentState(client, kind, component.id, state);
		return settle(component, () => readRunnable(client, kind, component.id), until);
	};
	// NiFi checks the settings again after a stop, and reports “validating” meanwhile.
	const isStopped = (now: Runnable): boolean => now.status !== 'Running' && now.status !== 'Validating' && now.threads === 0;

	switch (action) {
		case 'start':
			if (status === 'Running') throw new StateError(`${capitalize(text)} is already running.`);
			if (status === 'Disabled') throw new StateError(`${capitalize(text)} is disabled. Enable it first.`);
			if (problems.length > 0) throw new StateError(`${capitalize(text)} cannot start until this is fixed:\n${problems.map(p => `- ${p}`).join('\n')}`);
			return { summary: `Start ${text}`, warnings: [], run: () => set('RUNNING', now => now.status === 'Running') };
		case 'stop':
			if (status !== 'Running') throw new StateError(`${capitalize(text)} is not running (${status.toLowerCase()}).`);
			return { summary: `Stop ${text}`, warnings: [], run: () => set('STOPPED', isStopped) };
		case 'enable':
			if (status !== 'Disabled') throw new StateError(`${capitalize(text)} is not disabled (${status.toLowerCase()}).`);
			return { summary: `Enable ${text}`, warnings: ['It will be enabled but not started.'], run: () => set('STOPPED', now => now.status !== 'Disabled') };
		case 'disable':
			if (status === 'Disabled') throw new StateError(`${capitalize(text)} is already disabled.`);
			return {
				summary: status === 'Running' ? `Stop and disable ${text}` : `Disable ${text}`,
				warnings: [],
				run: async () => {
					// NiFi only disables what has fully stopped, and the state may have changed since the plan.
					if ((await readRunnable(client, kind, component.id)).status === 'Running') await set('STOPPED', isStopped);
					return set('DISABLED', now => now.status === 'Disabled');
				},
			};
	}
}

async function settle(component: Found, read: () => Promise<Runnable>, until: (now: Runnable) => boolean): Promise<string> {
	const deadline = Date.now() + SETTLE_TIMEOUT_MS;
	let now = await read();
	while (!until(now) && Date.now() < deadline) {
		await sleep(SETTLE_INTERVAL_MS);
		now = await read();
	}
	const state = `${capitalize(describe(component))} is now ${now.status.toLowerCase()}`;
	return until(now) ? state : `${state}. NiFi accepted the change, but ${now.threads > 0 ? `${now.threads} tasks are still finishing` : 'it has not taken effect yet'}.`;
}

// --- Process groups --------------------------------------------------------------

const GROUP_STATES = { start: 'RUNNING', stop: 'STOPPED', enable: 'ENABLED', disable: 'DISABLED' } as const;
type GroupCounts = Readonly<Record<'running' | 'stopped' | 'invalid' | 'disabled', number>>;

async function readGroup(client: NiFiClient, id: string): Promise<GroupCounts> {
	return toProcessGroup(await client.get<GroupEntityDto>(`/process-groups/${id}`), null);
}

const affectedBy = (action: Action, counts: GroupCounts): number =>
	({ start: counts.stopped, stop: counts.running, enable: counts.disabled, disable: counts.stopped + counts.invalid })[action];

async function planGroup(client: NiFiClient, component: Found, action: Action): Promise<StatePlan> {
	const counts = await readGroup(client, component.id);
	const affected = affectedBy(action, counts);
	const current = `${counts.running} running, ${counts.stopped} stopped, ${counts.invalid} invalid, ${counts.disabled} disabled`;
	if (affected === 0) throw new StateError(`There is nothing to ${action} in ${describe(component)} (${current}).`);

	const warnings = [
		...(component.groupId === null ? ['This is the whole NiFi flow.'] : []),
		...(action === 'start' && counts.invalid > 0 ? [`${counts.invalid} invalid components are skipped.`] : []),
		...(action === 'disable' && counts.running > 0 ? [`${counts.running} running components are skipped. Stop them first to disable them too.`] : []),
	];
	return {
		summary: `${capitalize(action)} everything in ${describe(component)}: ${affected} ${affected === 1 ? 'component' : 'components'}`,
		warnings,
		async run() {
			await setGroupState(client, component.id, GROUP_STATES[action]);
			const after = await settleGroup(client, component.id, action);
			return `${capitalize(describe(component))} now has ${after.running} running, ${after.stopped} stopped, ${after.invalid} invalid, ${after.disabled} disabled`;
		},
	};
}

/** Group changes are applied one component at a time, so wait until the numbers stop moving. */
async function settleGroup(client: NiFiClient, id: string, action: Action): Promise<GroupCounts> {
	const remaining = (c: GroupCounts): number => ({ start: c.stopped, stop: c.running, enable: c.disabled, disable: c.stopped })[action];
	const deadline = Date.now() + SETTLE_TIMEOUT_MS;
	let now = await readGroup(client, id);
	while (remaining(now) > 0 && Date.now() < deadline) {
		await sleep(SETTLE_INTERVAL_MS);
		now = await readGroup(client, id);
	}
	return now;
}

// --- Controller services -----------------------------------------------------------

interface ServiceDto {
	readonly component?: {
		readonly state?: string;
		readonly validationErrors?: readonly string[];
		readonly referencingComponents?: ReadonlyArray<{ readonly component?: { readonly name?: string; readonly state?: string } }>;
	};
}

async function planService(client: NiFiClient, component: Found, action: Action): Promise<StatePlan> {
	const read = (): Promise<ServiceDto> => client.get<ServiceDto>(`/controller-services/${component.id}`);
	const { component: service } = await read();
	const state = service?.state ?? 'UNKNOWN';
	const text = describe(component);
	const wanted = action === 'enable' ? 'ENABLED' : action === 'disable' ? 'DISABLED' : null;

	if (!wanted) throw new ChangeError(`${capitalize(text)} cannot be ${action === 'start' ? 'started' : 'stopped'}. Use enable or disable.`);
	if (state === wanted) throw new StateError(`${capitalize(text)} is already ${wanted.toLowerCase()}.`);
	if (wanted === 'ENABLED' && service?.validationErrors?.length) {
		throw new StateError(`${capitalize(text)} cannot be enabled until this is fixed:\n${service.validationErrors.map(p => `- ${p}`).join('\n')}`);
	}
	const users = (service?.referencingComponents ?? []).filter(r => r.component?.state === 'RUNNING' || r.component?.state === 'ENABLED');
	if (wanted === 'DISABLED' && users.length > 0) {
		throw new StateError(`${capitalize(text)} is in use. Stop or disable these first: ${users.map(r => `“${r.component?.name ?? 'hidden'}”`).join(', ')}.`);
	}
	return {
		summary: `${capitalize(action)} ${text}`,
		warnings: [],
		async run() {
			await setServiceState(client, component.id, wanted);
			const deadline = Date.now() + SETTLE_TIMEOUT_MS;
			let now = (await read()).component?.state;
			while (now !== wanted && Date.now() < deadline) {
				await sleep(SETTLE_INTERVAL_MS);
				now = (await read()).component?.state;
			}
			return `${capitalize(text)} is now ${now?.toLowerCase() ?? 'unknown'}${now === wanted ? '' : '. NiFi accepted the change, but it has not finished.'}`;
		},
	};
}

export function capitalize(text: string): string {
	return `${text[0]?.toUpperCase() ?? ''}${text.slice(1)}`;
}
