/**
 * The flow inside the fake NiFi: components with a run state and a revision, changed by the
 * same rules as NiFi's own. Tests build it with `add…` and read it back to see what was
 * really written.
 */
import { HttpReply } from './fake-http.js';

export type RunState = 'RUNNING' | 'STOPPED' | 'DISABLED';
export type PortKind = 'INPUT_PORT' | 'OUTPUT_PORT';
export type EndKind = 'PROCESSOR' | PortKind | 'FUNNEL';

interface Base {
	readonly id: string;
	readonly groupId: string;
	readonly name: string;
	readonly x: number;
	readonly y: number;
	/** Goes up with every change. NiFi rejects a change that names an older one. */
	readonly revision: number;
	/** False when the NiFi user may not view it: NiFi then leaves out `component`. */
	readonly readable: boolean;
}

export interface FakeGroup extends Omit<Base, 'groupId'> {
	readonly groupId: string | null;
	readonly comments: string;
	readonly versionControl: { readonly flowName: string; readonly version: number | string; readonly state: string } | null;
}

export interface FakeProcessor extends Base {
	readonly kind: 'PROCESSOR';
	readonly type: string;
	readonly state: RunState;
	readonly validationErrors: readonly string[];
	readonly relationships: ReadonlyArray<{ readonly name: string; readonly autoTerminate?: boolean }>;
	/** Merged into NiFi's `component.config`. */
	readonly config: Readonly<Record<string, unknown>>;
	/** Merged into NiFi's `status.aggregateSnapshot`. */
	readonly snapshot: Readonly<Record<string, number>>;
	readonly bulletins: readonly string[];
	/** Reads that still show a busy thread after a stop, as a long task does. */
	readonly readsUntilIdle: number;
}

export interface FakePort extends Base {
	readonly kind: PortKind;
	readonly state: RunState;
	readonly validationErrors: readonly string[];
}

export interface FakeFunnel extends Base { readonly kind: 'FUNNEL' }

export interface FakeConnection extends Base {
	readonly sourceId: string;
	readonly destinationId: string;
	readonly relationships: readonly string[];
	readonly queued: number;
	readonly queuedBytes: number;
	readonly percentCount: number;
	readonly percentBytes: number;
	readonly loadBalanceStrategy: string;
}

export interface FakeService extends Base {
	readonly type: string;
	readonly state: 'ENABLED' | 'DISABLED';
	readonly validationErrors: readonly string[];
	readonly usedBy: ReadonlyArray<{ readonly id: string; readonly name: string; readonly state: string }>;
}

type New<T extends { readonly id: string }, Required extends keyof T> = Pick<T, Required> & Partial<Omit<T, 'kind'>>;
type Runnable = FakeProcessor | FakePort;

export type FakeFlow = ReturnType<typeof createFakeFlow>;

const BASE = { x: 0, y: 0, revision: 0, readable: true } as const;

/** Ids look like NiFi's and count up, so a failing test always shows the same ones. */
export function createIds(): () => string {
	let last = 0;
	return () => `76100000-01a2-4000-8000-${(++last).toString(16).padStart(12, '0')}`;
}

export function createFakeFlow(nextId: () => string) {
	const groups = new Map<string, FakeGroup>();
	const processors = new Map<string, FakeProcessor>();
	const ports = new Map<string, FakePort>();
	const funnels = new Map<string, FakeFunnel>();
	const connections = new Map<string, FakeConnection>();
	const services = new Map<string, FakeService>();

	const rootId = nextId();
	groups.set(rootId, { ...BASE, id: rootId, groupId: null, name: 'NiFi Flow', comments: '', versionControl: null });

	const put = <T extends { readonly id: string }>(map: Map<string, T>, item: T): T => {
		map.set(item.id, item);
		return item;
	};
	const find = <T>(map: ReadonlyMap<string, T>, id: string, what: string): T => {
		const item = map.get(id);
		if (!item) throw new HttpReply(404, `Unable to find ${what} with id '${id}'.`);
		return item;
	};
	const endOf = (id: string): FakeProcessor | FakePort | FakeFunnel | undefined => processors.get(id) ?? ports.get(id) ?? funnels.get(id);

	/** The ids of a group and of everything below it. */
	const subtree = (id: string): string[] => [id, ...[...groups.values()].filter(group => group.groupId === id).flatMap(group => subtree(group.id))];

	function setRunState(item: Runnable, state: RunState): void {
		if (state === 'RUNNING' && item.validationErrors.length > 0) throw new HttpReply(409, `${item.id} cannot be started because it is not valid.`);
		if (state === 'RUNNING' && item.state === 'DISABLED') throw new HttpReply(409, `${item.id} cannot be started because it is not stopped. Current state is DISABLED`);
		if (state === 'DISABLED' && item.state === 'RUNNING') throw new HttpReply(409, `${item.id} cannot be disabled because it is not stopped.`);
		const changed = { ...item, state, revision: item.revision + 1 };
		if (changed.kind === 'PROCESSOR') processors.set(changed.id, changed);
		else ports.set(changed.id, changed);
	}

	return {
		rootId,
		groups, processors, ports, funnels, connections, services,
		find, endOf, subtree, setRunState,

		addGroup: (group: New<FakeGroup, 'name'>): FakeGroup =>
			put(groups, { ...BASE, id: nextId(), groupId: rootId, comments: '', versionControl: null, ...group }),
		addProcessor: (processor: New<FakeProcessor, 'name'>): FakeProcessor =>
			put(processors, {
				...BASE, kind: 'PROCESSOR', id: nextId(), groupId: rootId, type: 'org.apache.nifi.processors.attributes.UpdateAttribute',
				state: 'STOPPED', validationErrors: [], relationships: [{ name: 'success' }], config: {}, snapshot: {}, bulletins: [], readsUntilIdle: 0,
				...processor,
			}),
		addPort: (port: New<FakePort, 'name'> & { readonly kind: PortKind }): FakePort =>
			put(ports, { ...BASE, id: nextId(), groupId: rootId, state: 'STOPPED', validationErrors: [], ...port }),
		addFunnel: (funnel: Partial<FakeFunnel> = {}): FakeFunnel =>
			put(funnels, { ...BASE, kind: 'FUNNEL', id: nextId(), groupId: rootId, name: '', ...funnel }),
		addService: (service: New<FakeService, 'name'>): FakeService =>
			put(services, {
				...BASE, id: nextId(), groupId: rootId, type: 'org.apache.nifi.dbcp.DBCPConnectionPool', state: 'DISABLED', validationErrors: [], usedBy: [],
				...service,
			}),
		addConnection: (connection: New<FakeConnection, 'sourceId' | 'destinationId'>): FakeConnection =>
			put(connections, {
				...BASE, id: nextId(), groupId: endOf(connection.sourceId)?.groupId ?? rootId, name: '', relationships: [],
				queued: 0, queuedBytes: 0, percentCount: 0, percentBytes: 0, loadBalanceStrategy: 'DO_NOT_LOAD_BALANCE',
				...connection,
			}),

		/** Changes a component behind the app's back, as another NiFi user would. */
		updateProcessor: (id: string, change: Partial<FakeProcessor>): FakeProcessor => {
			const current = find(processors, id, 'processor');
			return put(processors, { ...current, revision: current.revision + 1, ...change });
		},
		updateService: (id: string, change: Partial<FakeService>): FakeService => {
			const current = find(services, id, 'controller service');
			return put(services, { ...current, revision: current.revision + 1, ...change });
		},
		renameGroup: (id: string, name: string): FakeGroup => {
			const current = find(groups, id, 'process group');
			return put(groups, { ...current, name, revision: current.revision + 1 });
		},

		/** Like NiFi, skips whatever cannot take the new state instead of failing. */
		setGroupState(id: string, state: RunState | 'ENABLED'): void {
			const inside = new Set(subtree(id));
			const runnables = [...processors.values(), ...ports.values()].filter(item => inside.has(item.groupId));
			for (const item of runnables) {
				const allowed = {
					RUNNING: item.state === 'STOPPED' && item.validationErrors.length === 0,
					STOPPED: item.state === 'RUNNING',
					ENABLED: item.state === 'DISABLED',
					DISABLED: item.state === 'STOPPED',
				}[state];
				if (allowed) setRunState(item, state === 'ENABLED' ? 'STOPPED' : state);
			}
		},
	};
}
