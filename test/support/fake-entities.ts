/** Shapes the fake flow into NiFi's JSON, modelled on answers of NiFi 1.28 and 2.2. */
import type { EndKind, FakeConnection, FakeFlow, FakeGroup, FakePort, FakeProcessor, FakeService } from './fake-flow.js';

const ALLOWED = { canRead: true, canWrite: true };
const DENIED = { canRead: false, canWrite: false };
const NO_NUMBERS = { bytesRead: 0, bytesWritten: 0, flowFilesIn: 0, bytesIn: 0, flowFilesOut: 0, bytesOut: 0, taskCount: 0, tasksDurationNanos: 0, activeThreadCount: 0 };

const entity = (item: { readonly id: string; readonly revision: number; readonly x: number; readonly y: number; readonly readable: boolean }) => ({
	id: item.id,
	revision: { version: item.revision },
	position: { x: item.x, y: item.y },
	permissions: item.readable ? ALLOWED : DENIED,
});

const runStatus = (item: FakeProcessor | FakePort): string => {
	if (item.state === 'DISABLED') return 'Disabled';
	if (item.kind === 'PROCESSOR' && item.state === 'STOPPED' && Date.now() < item.validatingUntil) return 'Validating';
	if (item.validationErrors.length > 0) return 'Invalid';
	return item.state === 'RUNNING' ? 'Running' : 'Stopped';
};

export function bulletinEntity(id: number, bulletin: { readonly message: string; readonly level?: string; readonly sourceId: string; readonly sourceName: string; readonly groupId: string | null; readonly nodeAddress?: string }) {
	const { nodeAddress, groupId, ...details } = bulletin;
	return {
		id, sourceId: bulletin.sourceId, timestamp: '21:55:14 IST', canRead: true,
		...(groupId !== null && { groupId }), ...(nodeAddress && { nodeAddress }),
		bulletin: { id, category: 'Log Message', level: 'ERROR', timestamp: '21:55:14 IST', ...(groupId !== null && { groupId }), ...details },
	};
}

export function processorEntity(p: FakeProcessor) {
	const status = runStatus(p);
	// NiFi puts the id where the name would be when the user may not see it.
	const name = p.readable ? p.name : p.id;
	const shared = {
		...entity(p),
		status: {
			groupId: p.groupId, id: p.id, name, runStatus: status,
			aggregateSnapshot: { id: p.id, groupId: p.groupId, name, type: p.readable ? p.type.split('.').at(-1) : 'Processor', runStatus: status, ...NO_NUMBERS, ...p.snapshot },
		},
	};
	if (!p.readable) return shared;
	return {
		...shared,
		bulletins: p.bulletins.map((message, i) => bulletinEntity(i + 1, { message, sourceId: p.id, sourceName: p.name, groupId: p.groupId })),
		component: {
			id: p.id, parentGroupId: p.groupId, name: p.name, type: p.type, state: p.state,
			validationErrors: p.validationErrors, validationStatus: p.validationErrors.length > 0 ? 'INVALID' : 'VALID',
			relationships: p.relationships.map(r => ({ description: '', autoTerminate: false, retry: false, ...r })),
			config: {
				properties: {}, descriptors: {}, schedulingPeriod: '0 sec', schedulingStrategy: 'TIMER_DRIVEN', executionNode: 'ALL',
				penaltyDuration: '30 sec', yieldDuration: '1 sec', runDurationMillis: 0, concurrentlySchedulableTaskCount: 1, comments: '',
				...p.config,
			},
		},
	};
}

export function portEntity(port: FakePort) {
	const status = runStatus(port);
	return {
		...entity(port),
		portType: port.kind,
		status: { id: port.id, groupId: port.groupId, name: port.name, runStatus: status, aggregateSnapshot: { ...NO_NUMBERS, runStatus: status } },
		...(port.readable && { component: { id: port.id, parentGroupId: port.groupId, name: port.name, state: port.state, type: port.kind, validationErrors: port.validationErrors } }),
	};
}

export function groupEntity(flow: FakeFlow, group: FakeGroup) {
	const inside = new Set(flow.subtree(group.id));
	const runnables = [...flow.processors.values(), ...flow.ports.values()].filter(item => inside.has(item.groupId));
	const queues = [...flow.connections.values()].filter(connection => inside.has(connection.groupId));
	const count = (status: string): number => runnables.filter(item => runStatus(item) === status).length;
	const ownPorts = (kind: string): number => [...flow.ports.values()].filter(port => port.groupId === group.id && port.kind === kind).length;
	return {
		...entity(group),
		bulletins: [],
		runningCount: count('Running'), stoppedCount: count('Stopped'), invalidCount: count('Invalid'), disabledCount: count('Disabled'),
		inputPortCount: ownPorts('INPUT_PORT'), outputPortCount: ownPorts('OUTPUT_PORT'),
		status: {
			id: group.id, name: group.readable ? group.name : group.id,
			aggregateSnapshot: {
				flowFilesQueued: queues.reduce((sum, c) => sum + c.queued, 0), bytesQueued: queues.reduce((sum, c) => sum + c.queuedBytes, 0),
			},
		},
		...(group.readable && {
			component: {
				id: group.id, name: group.name, comments: group.comments,
				...(group.groupId && { parentGroupId: group.groupId }),
				...(group.versionControl && { versionControlInformation: group.versionControl }),
			},
		}),
	};
}

function connectable(flow: FakeFlow, id: string): { id: string; groupId: string; type: EndKind; name: string } {
	const end = flow.endOf(id);
	return { id, groupId: end?.groupId ?? '', type: end?.kind ?? 'PROCESSOR', name: end?.kind === 'FUNNEL' ? 'Funnel' : end?.name ?? id };
}

export function connectionEntity(flow: FakeFlow, c: FakeConnection) {
	const [source, destination] = [connectable(flow, c.sourceId), connectable(flow, c.destinationId)];
	return {
		...entity(c),
		sourceId: source.id, sourceGroupId: source.groupId, sourceType: source.type,
		destinationId: destination.id, destinationGroupId: destination.groupId, destinationType: destination.type,
		bends: [],
		status: {
			id: c.id, groupId: c.groupId, name: c.name, sourceName: source.name, destinationName: destination.name,
			aggregateSnapshot: {
				sourceName: source.name, destinationName: destination.name, flowFilesQueued: c.queued, bytesQueued: c.queuedBytes,
				percentUseCount: c.percentCount, percentUseBytes: c.percentBytes,
			},
		},
		...(c.readable && {
			component: {
				id: c.id, parentGroupId: c.groupId, source, destination,
				// Left out, not empty, when nobody named the connection.
				...(c.name && { name: c.name }),
				...(c.relationships.length > 0 && { selectedRelationships: c.relationships }),
				backPressureObjectThreshold: 10_000, backPressureDataSizeThreshold: '1 GB', flowFileExpiration: '0 sec',
				loadBalanceStrategy: c.loadBalanceStrategy, loadBalanceCompression: 'DO_NOT_COMPRESS', loadBalanceStatus: 'LOAD_BALANCE_NOT_CONFIGURED',
			},
		}),
	};
}

function breadcrumb(flow: FakeFlow, group: FakeGroup): object {
	const parent = group.groupId ? flow.groups.get(group.groupId) : undefined;
	return {
		id: group.id,
		permissions: group.readable ? ALLOWED : DENIED,
		...(group.readable && { breadcrumb: { id: group.id, name: group.name } }),
		...(parent && { parentBreadcrumb: breadcrumb(flow, parent) }),
	};
}

export function groupFlowEntity(flow: FakeFlow, group: FakeGroup) {
	const here = <T extends { readonly groupId: string | null }>(items: ReadonlyMap<string, T>): T[] => [...items.values()].filter(item => item.groupId === group.id);
	const ports = here(flow.ports);
	return {
		permissions: ALLOWED,
		processGroupFlow: {
			id: group.id,
			...(group.groupId && { parentGroupId: group.groupId }),
			breadcrumb: breadcrumb(flow, group),
			flow: {
				processGroups: here(flow.groups).map(child => groupEntity(flow, child)),
				remoteProcessGroups: [],
				processors: here(flow.processors).map(processorEntity),
				inputPorts: ports.filter(port => port.kind === 'INPUT_PORT').map(portEntity),
				outputPorts: ports.filter(port => port.kind === 'OUTPUT_PORT').map(portEntity),
				connections: here(flow.connections).map(connection => connectionEntity(flow, connection)),
				labels: [],
				funnels: here(flow.funnels).map(entity),
			},
			lastRefreshed: '21:55:14 IST',
		},
	};
}

export function serviceEntity(flow: FakeFlow, service: FakeService) {
	return {
		...entity(service),
		parentGroupId: service.groupId,
		component: {
			id: service.id, parentGroupId: service.groupId, name: service.name, type: service.type, state: service.state,
			validationErrors: service.validationErrors,
			referencingComponents: service.usedBy.map(user => ({
				id: user.id,
				component: {
					...user, groupId: (flow.processors.get(user.id) ?? flow.services.get(user.id))?.groupId,
					referenceType: flow.services.has(user.id) ? 'ControllerService' : 'Processor',
				},
			})),
		},
	};
}

/** NiFi's search looks at names, ids, types and property values, whatever the case. */
export function searchResults(flow: FakeFlow, text: string, findsServices: boolean) {
	const wanted = text.toLowerCase();
	const search = <T extends { readonly id: string; readonly name: string; readonly groupId: string | null }>(items: ReadonlyMap<string, T>, more: (item: T) => readonly string[] = () => []) =>
		[...items.values()]
			.filter(item => item.groupId !== null && [item.name, item.id, ...more(item)].some(value => value.toLowerCase().includes(wanted)))
			.map(item => ({
				id: item.id, groupId: item.groupId, name: item.name,
				parentGroup: { id: item.groupId, name: flow.groups.get(item.groupId ?? '')?.name },
				matches: [item.id.toLowerCase().includes(wanted) ? `Id: ${item.id}` : `Name: ${item.name}`],
			}));
	return {
		searchResultsDTO: {
			processorResults: search(flow.processors, p => [p.type, ...Object.values((p.config.properties ?? {}) as Record<string, string | null>).filter(value => value !== null)]),
			connectionResults: search(flow.connections),
			processGroupResults: search(flow.groups),
			inputPortResults: search(new Map([...flow.ports].filter(([, port]) => port.kind === 'INPUT_PORT'))),
			outputPortResults: search(new Map([...flow.ports].filter(([, port]) => port.kind === 'OUTPUT_PORT'))),
			remoteProcessGroupResults: [],
			funnelResults: search(flow.funnels),
			labelResults: [],
			parameterContextResults: [],
			parameterResults: [],
			...(findsServices && { controllerServiceNodeResults: search(flow.services) }),
		},
	};
}
