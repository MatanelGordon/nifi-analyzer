import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readFindings, readProcessorRows } from '../../src/analysis/findings.js';
import type { AnalysisStore } from '../../src/analysis/store.js';
import type { Processor, StatusPoint } from '../../src/nifi/model.js';
import type { Finding, FindingKind, ProcessorRow } from '../../src/shared/api.js';
import { useResources } from '../support/cleanup.js';
import { inDatabase, writeDatabase } from '../support/database.js';
import { aConnection, aFlow, aPoint, aProcessor } from '../support/models.js';

const resources = useResources();
const NOW = Date.UTC(2026, 11, 14, 19, 0, 0);
const WINDOW_NANOS = 5 * 60 * 1e9;
const HOUR_MS = 3_600_000;

const database = (fill: (store: AnalysisStore) => void): string => writeDatabase(path.join(resources.tempDir(), 'a.db'), fill);
const find = (kind: FindingKind, fill: (store: AnalysisStore) => void): Finding[] => inDatabase(database(fill), readFindings).filter(finding => finding.kind === kind);
const busy = (share: number): Partial<StatusPoint> => ({ taskNanos: WINDOW_NANOS * share, taskCount: 300 });

interface Measured { readonly processor?: Partial<Processor>; readonly total: readonly StatusPoint[]; readonly nodes?: Readonly<Record<string, readonly StatusPoint[]>> }

const measure = ({ processor, total, nodes = {} }: Measured) => (store: AnalysisStore): void => {
	store.saveGroup(aFlow({ processors: [aProcessor({ id: 'p', name: 'Enrich', ...processor })] }));
	store.saveHistory('p', { total, nodes: Object.entries(nodes).map(([id, points]) => ({ id, address: `${id}.example`, apiPort: 8080, points })) });
};

describe('an overloaded processor', () => {
	const row = (measured: Measured): ProcessorRow | undefined => inDatabase(database(measure(measured)), db => readProcessorRows(db, 10))[0];

	it('is one whose tasks fill the time it has', () => {
		const [finding] = find('overloaded', measure({ total: [aPoint(NOW, busy(0.95))] }));
		expect(finding).toMatchObject({
			severity: 'critical', title: '“Enrich” has no spare capacity', component: { id: 'p', type: 'UpdateAttribute' }, connectionId: null,
			detail: 'It is busy 95% of the time. One task takes 950 ms on average, with 1 concurrent task.',
		});
		expect(find('overloaded', measure({ total: [aPoint(NOW, busy(0.75))] }))).toMatchObject([{ severity: 'warning' }]);
		expect(find('overloaded', measure({ total: [aPoint(NOW, busy(0.6))] }))).toEqual([]);
	});

	it('has more time with more concurrent tasks', () => {
		expect(row({ processor: { concurrentTasks: 4 }, total: [aPoint(NOW, busy(2))] })?.load).toBeCloseTo(0.5);
	});

	it('has more time on more nodes, unless it runs on the primary node only', () => {
		const nodes = { n1: [aPoint(NOW)], n2: [aPoint(NOW)] };
		expect(row({ total: [aPoint(NOW, busy(1))], nodes })?.load).toBeCloseTo(0.5);
		expect(row({ processor: { execution: 'PRIMARY_NODE' }, total: [aPoint(NOW, busy(1))], nodes })?.load).toBeCloseTo(1);
	});

	it('is judged by its last hour, so that a quiet night does not hide a busy day', () => {
		const total = [...Array.from({ length: 50 }, (_, i) => aPoint(NOW - 2 * HOUR_MS - i * 60_000)), aPoint(NOW, busy(0.95))];
		expect(row({ total })?.load).toBeCloseTo(0.95);
	});

	it('never exceeds 100 percent in words, and has no load without history', () => {
		expect(find('overloaded', measure({ total: [aPoint(NOW, busy(1.4))] }))[0]?.detail).toContain('busy 100% of the time');
		expect(row({ total: [] })).toMatchObject({ load: 0, tasks: 0, averageTaskMs: 0 });
	});

	it.each([[0.0005, 'less than 1 ms'], [2500, '2.5 s'], [90_000, '1.5 min'], [7_200_000, '2.0 h']])('has task times a person can read: %d ms is %s', (ms, text) => {
		const total = [aPoint(NOW, { taskCount: WINDOW_NANOS / 1e6 / ms, taskNanos: WINDOW_NANOS })];
		expect(find('overloaded', measure({ total }))[0]?.detail).toContain(`takes ${text} on average`);
	});
});

describe('a component that reports errors', () => {
	const error = (message: string, level = 'ERROR', sourceId: string | null = 'p') =>
		({ level, message, sourceId, sourceName: 'Enrich', groupId: 'root-id', nodeAddress: null, time: '' });

	it('is listed once with the number of errors and the latest message', () => {
		const findings = find('errors', store => {
			store.saveGroup(aFlow({ processors: [aProcessor({ id: 'p', name: 'Enrich' })] }));
			store.saveBulletins([error('Enrich[id=p] first'), error('just a warning', 'WARNING'), error('Enrich[id=p] last'), error('nobody', 'ERROR', null)]);
		});
		expect(findings).toMatchObject([{ severity: 'critical', title: '“Enrich” reports errors', detail: '2 in the last five minutes. Latest: last' }]);
	});

	it('can be something other than a processor, such as a controller service', () => {
		const findings = find('errors', store => {
			store.saveGroup(aFlow());
			store.saveBulletins([{ ...error(`Pool[id=s] ${'x'.repeat(1000)}`), sourceId: 's', sourceName: 'Pool' }]);
		});
		expect(findings).toMatchObject([{ component: { id: 's', name: 'Pool', type: '', groupPath: 'NiFi Flow' } }]);
		expect(findings[0]?.detail.length).toBeLessThan(400);
	});
});

describe('a processor that does not run', () => {
	it('because it is invalid shows the first problem', () => {
		const findings = find('invalid', store => store.saveGroup(aFlow({
			processors: [aProcessor({ id: 'a', status: 'Invalid', validationErrors: ['URL is required', 'second'] }), aProcessor({ id: 'b', status: 'Invalid' }), aProcessor({ id: 'c' })],
		})));
		expect(findings.map(finding => finding.detail)).toEqual(['URL is required', 'NiFi marks it as invalid.']);
	});

	it.each(['Stopped', 'Disabled', 'Invalid'] as const)('although FlowFiles wait for it is reported when it is %s', status => {
		const findings = find('unread-queue', store => store.saveGroup(aFlow({
			processors: [aProcessor({ id: 'a' }), aProcessor({ id: 'p', status })],
			connections: [aConnection('a', 'p', { queuedCount: 1200 }), aConnection('a', 'p', { id: 'second', queuedCount: 34 })],
		})));
		expect(findings).toMatchObject([{ severity: 'warning', detail: `1,234 FlowFiles are queued and it is ${status.toLowerCase()}.` }]);
	});

	it('is fine when nothing waits for it', () => {
		expect(find('unread-queue', store => store.saveGroup(aFlow({ processors: [aProcessor({ id: 'p', status: 'Stopped' })], connections: [aConnection('a', 'p')] })))).toEqual([]);
	});
});

describe('a long wait between two processors', () => {
	const waiting = (before: number, after: number) => (store: AnalysisStore): void => {
		store.saveGroup(aFlow({ processors: [aProcessor({ id: 'a' }), aProcessor({ id: 'b' })], connections: [aConnection('a', 'b')] }));
		store.saveHistory('a', { total: [aPoint(NOW + 1000, { averageLineageMs: before })], nodes: [] });
		store.saveHistory('b', { total: [aPoint(NOW + 4000, { averageLineageMs: after })], nodes: [] });
	};

	it('shows in the age of the FlowFiles before and after', () => {
		expect(find('queue-wait', waiting(1000, 121_000))).toMatchObject([{ connectionId: 'a->b', component: { id: 'b' }, detail: 'On average 2.0 min pass between “a” and “b”.' }]);
	});

	it('is found quickly in a large flow with a whole day of history', () => {
		const ids = Array.from({ length: 300 }, (_, i) => `p${i}`);
		const day = Array.from({ length: 288 }, (_, i) => NOW + i * 300_000);
		const file = database(store => {
			store.saveGroup(aFlow({ processors: ids.map(id => aProcessor({ id })), connections: ids.slice(1).map((id, i) => aConnection(`p${i}`, id)) }));
			ids.forEach((id, i) => store.saveHistory(id, { total: day.map(time => aPoint(time, { averageLineageMs: 1 + i * 100_000 })), nodes: [] }));
		});
		const startedAt = performance.now();
		expect(inDatabase(file, readFindings).filter(finding => finding.kind === 'queue-wait')).toHaveLength(25);
		// Comparing every point with every other one took half a minute.
		expect(performance.now() - startedAt).toBeLessThan(4000);
	}, 30_000);

	it('keeps two waits apart that come from processors of the same name', () => {
		const findings = find('queue-wait', store => {
			store.saveGroup(aFlow({
				processors: [aProcessor({ id: 'a1', name: 'Same' }), aProcessor({ id: 'a2', name: 'Same' }), aProcessor({ id: 'b' })],
				connections: [aConnection('a1', 'b'), aConnection('a2', 'b')],
			}));
			for (const id of ['a1', 'a2']) store.saveHistory(id, { total: [aPoint(NOW + 1000, { averageLineageMs: 1000 })], nodes: [] });
			store.saveHistory('b', { total: [aPoint(NOW + 4000, { averageLineageMs: 121_000 })], nodes: [] });
		});
		expect(findings).toHaveLength(2);
		expect(new Set(findings.map(finding => finding.id)).size).toBe(2);
	});

	it('is not reported under a minute, or when one side had nothing to do', () => {
		expect(find('queue-wait', waiting(1000, 50_000))).toEqual([]);
		expect(find('queue-wait', waiting(0, 500_000))).toEqual([]);
	});
});

describe('uneven work in a cluster', () => {
	const spread = (processor: Partial<Processor>, ...inputs: readonly number[]) =>
		measure({ processor, total: [], nodes: Object.fromEntries(inputs.map((inputCount, i) => [`n${i + 1}`, [aPoint(NOW, { inputCount })]])) });

	it('is reported with the node that does most of it', () => {
		expect(find('uneven-nodes', spread({}, 200, 9000, 100))).toMatchObject([{ severity: 'info', detail: 'n2.example handles 9,000 FlowFiles in five minutes. The average per node is 3,100.' }]);
		expect(find('uneven-nodes', spread({}, 9000, 0))).toHaveLength(1);
	});

	it.each([
		['the load is even', {}, [3000, 3100, 2900]], ['there is little to do', {}, [900, 0, 0]],
		['it is meant to run on one node', { execution: 'PRIMARY_NODE' as const }, [9000, 0, 0]], ['there is only one node', {}, [9000]],
	])('is not reported when %s', (_, processor, inputs) => {
		expect(find('uneven-nodes', spread(processor, ...inputs))).toEqual([]);
	});
});

describe('the list of findings', () => {
	it('starts with the worst', () => {
		const findings = inDatabase(database(store => store.saveGroup(aFlow({
			processors: [aProcessor({ id: 'a', status: 'Invalid' }), aProcessor({ id: 'b' })], connections: [aConnection('x', 'b', { percentUsedCount: 100, queuedCount: 1 })],
		}))), readFindings);
		expect(findings.map(finding => finding.severity)).toEqual(['critical', 'warning']);
	});

	it('tells which groups a finding is inside of, also when groups share a name', () => {
		const crumb = (id: string, name: string) => ({ id, name });
		const findings = inDatabase(database(store => {
			store.saveGroup(aFlow({ id: 'root', name: 'NiFi Flow', path: [crumb('root', 'NiFi Flow')] }));
			for (const id of ['first', 'second']) {
				store.saveGroup(aFlow({
					id, name: 'Ingest', parentId: 'root', path: [crumb('root', 'NiFi Flow'), crumb(id, 'Ingest')],
					processors: id === 'second' ? [aProcessor({ id: 'p', status: 'Invalid', groupId: id })] : [],
				}));
			}
		}), readFindings);
		expect(findings).toMatchObject([{ kind: 'invalid', groupIds: ['second', 'root'] }]);
	});

	it('is empty for an empty flow', () => {
		expect(inDatabase(database(store => store.saveGroup(aFlow())), readFindings)).toEqual([]);
	});

	it('stays short in a flow where everything is broken', () => {
		const processors = Array.from({ length: 60 }, (_, i) => aProcessor({ id: `p${i}`, status: 'Invalid' }));
		expect(find('invalid', store => store.saveGroup(aFlow({ processors })))).toHaveLength(25);
	});
});
