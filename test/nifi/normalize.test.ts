import { describe, expect, it } from 'vitest';
import type { GroupFlowResponse, ProcessorEntityDto } from '../../src/nifi/dto.js';
import {
	SENSITIVE_PLACEHOLDER, toBulletins, toConnection, toGroupFlow, toPort, toProcessGroup, toProcessor, toProperties, toStatusHistory,
} from '../../src/nifi/normalize.js';

describe('a processor', () => {
	it('is read with its settings, numbers and relationships', () => {
		const processor = toProcessor({
			id: 'p1', position: { x: 3, y: 4 },
			component: {
				name: 'Enrich', type: 'org.apache.nifi.processors.standard.InvokeHTTP', parentGroupId: 'g1', state: 'RUNNING', validationErrors: [],
				relationships: [{ name: 'Response', description: 'ok' }, { name: 'Failure', autoTerminate: true }],
				config: { runDurationMillis: 25, concurrentlySchedulableTaskCount: 4, executionNode: 'PRIMARY', schedulingPeriod: '5 sec', schedulingStrategy: 'CRON_DRIVEN' },
			},
			status: { runStatus: 'Running', aggregateSnapshot: { flowFilesIn: 7, tasksDurationNanos: 9, activeThreadCount: 2 } },
		}, 'fallback');
		expect(processor).toMatchObject({
			id: 'p1', name: 'Enrich', type: 'InvokeHTTP', groupId: 'g1', readable: true, position: { x: 3, y: 4 }, status: 'Running',
			runDurationMs: 25, concurrentTasks: 4, execution: 'PRIMARY_NODE', runSchedule: '5 sec', schedulingStrategy: 'CRON_DRIVEN',
			relationships: [{ name: 'Response', description: 'ok', autoTerminated: false }, { name: 'Failure', description: '', autoTerminated: true }],
		});
		expect(processor.throughput).toMatchObject({ inCount: 7, taskNanos: 9, activeThreads: 2, outCount: 0 });
	});

	it('without `component`, because the user may not read it, keeps its id, place and state', () => {
		const hidden = toProcessor({
			id: 'p1', position: { x: 1, y: 2 }, permissions: { canRead: false },
			status: { name: 'p1', groupId: 'g1', runStatus: 'Running', aggregateSnapshot: { type: 'Processor' } },
		}, 'fallback');
		expect(hidden).toMatchObject({ id: 'p1', readable: false, name: 'No permission to view', groupId: 'g1', type: 'Processor', status: 'Running', properties: {}, concurrentTasks: 1 });
	});

	it('that is completely empty does not break the rest', () => {
		expect(toProcessor({}, 'g1')).toMatchObject({ id: '', groupId: 'g1', type: 'Unknown', status: 'Unknown', readable: false });
	});

	it.each<[string, ProcessorEntityDto, string]>([
		['what NiFi reports', { component: { state: 'STOPPED' }, status: { runStatus: 'Validating' } }, 'Validating'],
		['the snapshot when there is no status', { status: { aggregateSnapshot: { runStatus: 'Disabled' } } }, 'Disabled'],
		['invalid settings when there is no status', { component: { state: 'STOPPED', validationStatus: 'INVALID' } }, 'Invalid'],
		['the configured state as a last resort', { component: { state: 'RUNNING' } }, 'Running'],
		['the configured state when the status is a word we do not know', { component: { state: 'DISABLED' }, status: { runStatus: 'Dreaming' } }, 'Disabled'],
	])('takes its state from %s', (_, entity, status) => {
		expect(toProcessor(entity, 'g1').status).toBe(status);
	});
});

describe('properties', () => {
	it('never contain a secret, whether it is set, unset or added by the user', () => {
		const properties = toProperties({
			properties: { Password: 'hunter2', Token: null, 'my.secret': 'abc' },
			descriptors: { Password: { sensitive: true }, Token: { propertyDescriptor: { sensitive: true } } },
			sensitiveDynamicPropertyNames: ['my.secret'],
		});
		expect(properties).toEqual({ Password: SENSITIVE_PLACEHOLDER, Token: SENSITIVE_PLACEHOLDER, 'my.secret': SENSITIVE_PLACEHOLDER });
	});

	it('show the default where nothing is set, and null where there is none', () => {
		expect(toProperties({
			properties: { Method: null, URL: 'http://a', Extra: null },
			descriptors: { Method: { defaultValue: 'GET' }, URL: { defaultValue: 'http://default' }, Extra: {}, Missing: { defaultValue: 'x' } },
		})).toEqual({ Method: 'GET', URL: 'http://a', Extra: null, Missing: 'x' });
	});

	it('keep a value that consists of white space, such as a space used as a delimiter', () => {
		expect(toProperties({
			properties: { 'Argument Delimiter': ' ', 'Demarcator File': '\n' },
			descriptors: { 'Argument Delimiter': { defaultValue: ';' }, 'Demarcator File': {} },
		})).toEqual({ 'Argument Delimiter': ' ', 'Demarcator File': '\n' });
	});
});

describe('a port', () => {
	it('that is stopped with problems counts as invalid, as on the canvas', () => {
		expect(toPort({ id: 'x', component: { name: 'in', state: 'STOPPED', validationErrors: ['not connected'] } }, 'INPUT_PORT', 'g1')).toMatchObject({ status: 'Invalid', name: 'in', groupId: 'g1' });
		expect(toPort({ id: 'x', component: { name: 'in', state: 'RUNNING' }, status: { runStatus: 'Running' } }, 'INPUT_PORT', 'g1').status).toBe('Running');
	});

	it('that is hidden keeps its id', () => {
		expect(toPort({ id: 'x' }, 'OUTPUT_PORT', 'g1')).toMatchObject({ id: 'x', readable: false, name: 'No permission to view', status: 'Unknown' });
	});
});

describe('a process group', () => {
	it('shows its counts, queue and version', () => {
		expect(toProcessGroup({
			id: 'g', runningCount: 1, stoppedCount: 2, invalidCount: 3, disabledCount: 4, versionedFlowState: 'STALE',
			component: { name: 'Billing', parentGroupId: 'r', versionControlInformation: { flowName: 'billing', version: 7 } },
			status: { aggregateSnapshot: { flowFilesQueued: 5, bytesQueued: 6 } },
		}, 'fallback')).toMatchObject({ running: 1, stopped: 2, invalid: 3, disabled: 4, queuedCount: 5, queuedBytes: 6, parentId: 'r', version: { flowName: 'billing', version: '7', state: 'STALE' } });
	});

	it('that is hidden falls back to the group it was found in', () => {
		expect(toProcessGroup({ id: 'g' }, 'parent')).toMatchObject({ readable: false, parentId: 'parent', version: null });
	});
});

describe('a connection', () => {
	it.each([['0 sec', null], ['00 days', null], [undefined, null], ['5 min', '5 min'], ['10 sec', '10 sec']])('that expires FlowFiles after %s is understood as %s', (flowFileExpiration, expected) => {
		expect(toConnection({ id: 'c', component: { ...(flowFileExpiration && { flowFileExpiration }) } }, 'g').expiration).toBe(expected);
	});

	it('is named after its relationships when nobody named it', () => {
		expect(toConnection({ id: 'c', component: { selectedRelationships: ['success', 'retry'] } }, 'g').name).toBe('success, retry');
		expect(toConnection({ id: 'c', component: { name: '  ', selectedRelationships: ['success'] } }, 'g').name).toBe('success');
		expect(toConnection({ id: 'c', component: { name: 'orders' } }, 'g').name).toBe('orders');
	});

	it('reports the fuller of its two limits', () => {
		const connection = toConnection({ id: 'c', component: {}, status: { aggregateSnapshot: { percentUseCount: 20, percentUseBytes: 90 } } }, 'g');
		expect(connection).toMatchObject({ percentUsed: 90, percentUsedCount: 20, percentUsedBytes: 90 });
	});

	it('that is hidden still knows what it connects, but not the names', () => {
		const hidden = toConnection({
			id: 'c', sourceId: 's', sourceGroupId: 'g1', sourceType: 'OUTPUT_PORT', destinationId: 'd', destinationGroupId: 'g2', destinationType: 'FUNNEL',
			status: { aggregateSnapshot: { sourceName: 'secret name' } },
		}, 'g');
		expect(hidden.source).toEqual({ id: 's', groupId: 'g1', type: 'OUTPUT_PORT', name: 'No permission to view' });
		expect(hidden.destination).toMatchObject({ id: 'd', type: 'FUNNEL', name: 'Funnel' });
		expect(hidden.readable).toBe(false);
	});

	it('has load balancing only when it is switched on', () => {
		expect(toConnection({ component: { loadBalanceStrategy: 'DO_NOT_LOAD_BALANCE' } }, 'g').loadBalance).toBeNull();
		expect(toConnection({ component: { loadBalanceStrategy: 'PARTITION_BY_ATTRIBUTE', loadBalancePartitionAttribute: 'region' } }, 'g').loadBalance)
			.toEqual({ strategy: 'PARTITION_BY_ATTRIBUTE', partitionAttribute: 'region', compression: null, status: null });
	});
});

describe('a process group with its content', () => {
	it('knows its path from the top, even when a group on the way is hidden', () => {
		const response: GroupFlowResponse = {
			processGroupFlow: {
				id: 'c', parentGroupId: 'b',
				breadcrumb: { id: 'c', breadcrumb: { id: 'c', name: 'Child' }, parentBreadcrumb: { id: 'b', parentBreadcrumb: { id: 'a', breadcrumb: { name: 'NiFi Flow' } } } },
			},
		};
		expect(toGroupFlow(response)).toMatchObject({
			name: 'Child', parentId: 'b', path: [{ id: 'a', name: 'NiFi Flow' }, { id: 'b', name: 'No permission to view' }, { id: 'c', name: 'Child' }],
			groups: [], processors: [], connections: [],
		});
	});

	it('includes labels, funnels and remote groups, and skips hidden labels', () => {
		const flow = toGroupFlow({
			processGroupFlow: {
				id: 'g',
				flow: {
					labels: [{ id: 'l1', position: { x: 1 }, dimensions: { width: 10, height: 20 }, component: { label: 'Note', style: { 'background-color': '#fff7d7' } } }, { id: 'l2' }, { id: 'l3', component: {} }],
					funnels: [{ id: 'f' }],
					remoteProcessGroups: [{ id: 'r', component: { name: 'Remote', targetUri: 'https://other', transmitting: true } }, { id: 'hidden' }],
				},
			},
		});
		expect(flow.labels).toEqual([
			{ id: 'l1', x: 1, y: 0, text: 'Note', width: 10, height: 20, color: '#fff7d7' }, { id: 'l3', x: 0, y: 0, text: '', width: 150, height: 150, color: null },
		]);
		expect(flow.funnels).toEqual([{ id: 'f', position: { x: 0, y: 0 } }]);
		expect(flow.remoteGroups).toMatchObject([{ name: 'Remote', transmitting: true }, { readable: false, transmitting: false }]);
	});

	it('is empty but usable when NiFi sends nothing at all', () => {
		expect(toGroupFlow({})).toMatchObject({ id: '', name: '', parentId: null, path: [], processors: [] });
	});
});

describe('messages and history', () => {
	it('skip messages the user may not read', () => {
		expect(toBulletins([{ id: 1, canRead: false }, { id: 2, sourceId: 's', groupId: 'g', nodeAddress: 'node1:8080', timestamp: '10:00:00 IST', bulletin: { message: 'broken' } }])).toEqual([
			{ level: 'INFO', message: 'broken', sourceId: 's', sourceName: null, groupId: 'g', nodeAddress: 'node1:8080', time: '10:00:00 IST' },
		]);
		expect(toBulletins(undefined)).toEqual([]);
	});

	it('fill in zeros for readings NiFi left out, and drop readings without a time', () => {
		const history = toStatusHistory({
			statusHistory: {
				aggregateSnapshots: [{ timestamp: 5, statusMetrics: { taskCount: 3 } }, { timestamp: 6 }, { statusMetrics: { taskCount: 9 } }],
				nodeSnapshots: [{ nodeId: 'n1', statusSnapshots: [{ timestamp: 5 }] }, { address: 'no id' }],
			},
		});
		expect(history.total.map(point => [point.timestamp, point.taskCount, point.inputCount])).toEqual([[5, 3, 0], [6, 0, 0]]);
		expect(history.nodes).toMatchObject([{ id: 'n1', address: 'unknown', apiPort: 0 }]);
		expect(toStatusHistory({})).toEqual({ total: [], nodes: [] });
	});
});
