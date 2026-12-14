import { describe, expect, it } from 'vitest';
import { insightsFor, worstOf } from '../src/canvas/insights.js';
import { isHere, linkTarget, placeOf } from '../src/canvas/place.js';
import { fromLocation, toPath, type Route } from '../src/hooks/use-route.js';
import { nifiLink } from '../src/nifi-link.js';
import { toCsv } from '../src/query/csv.js';
import type { AnalysisReport, Finding, GroupFlow, SessionInfo } from '../src/types.js';

describe('addresses of the app', () => {
	it.each<Route>([
		{ page: 'flow', groupId: 'root', selected: null }, { page: 'flow', groupId: 'a b/c', selected: 'x&y' },
		{ page: 'analyses', analysisId: null }, { page: 'analyses', analysisId: '1' }, { page: 'query', analysisId: '1' }, { page: 'changes' }, { page: 'connect' },
	])('lead back to the same page: %o', route => {
		const url = new URL(toPath(route), 'http://app');
		expect(fromLocation(url.pathname, url.search)).toEqual(route);
	});

	it('that make no sense open the flow', () => {
		expect(fromLocation('/nonsense', '')).toMatchObject({ page: 'flow', groupId: 'root' });
		expect(fromLocation('/flow/%E0%A4%A', '')).toMatchObject({ page: 'flow', groupId: '%E0%A4%A' });
	});
});

describe('links into NiFi', () => {
	const session = (majorVersion: number): SessionInfo => ({ url: 'https://nifi:8443', nifi: { version: `${majorVersion}.0.0`, majorVersion, timezone: 'UTC' } } as SessionInfo);

	it('differ between the versions', () => {
		const component = { id: 'p1', kind: 'PROCESSOR' };
		expect(nifiLink(session(1), 'g1', component)).toBe('https://nifi:8443/nifi/?processGroupId=g1&componentIds=p1');
		expect(nifiLink(session(2), 'g1', component)).toBe('https://nifi:8443/nifi/#/process-groups/g1/Processor/p1');
		expect(nifiLink(session(2), 'g1')).toBe('https://nifi:8443/nifi/#/process-groups/g1');
	});
});

describe('a CSV file', () => {
	it('quotes what needs it and keeps empty values empty', () => {
		expect(toCsv({ columns: ['name', 'n'], rows: [['a,b', 1], ['say "hi"', null], ['two\nlines', -2.5]] })).toBe('name,n\r\n"a,b",1\r\n"say ""hi""",\r\n"two\nlines",-2.5');
	});

	it.each(['=1+1', '+1', '-1', '@x', '\tx'])('does not let a spreadsheet run “%s” as a formula', value => {
		expect(toCsv({ columns: ['c'], rows: [[value]] }).split('\r\n')[1]).toBe(`'${value}`);
	});
});

describe('findings on the canvas', () => {
	const finding = (severity: Finding['severity'], ...groupIds: readonly string[]): Finding => ({
		id: `${severity}-${groupIds[0]}`, severity, kind: 'errors', title: '', detail: '', advice: '', connectionId: null, groupIds,
		component: { id: 'p', name: '', type: '', groupId: groupIds[0] ?? null, groupPath: 'NiFi Flow / Ingest' },
	});

	it('count for every group around the component, but not for another one with the same name', () => {
		const findings = [finding('warning', 'retries', 'first', 'root'), finding('critical', 'second', 'root')];
		const flow = { groups: [{ id: 'first', name: 'Ingest' }, { id: 'second', name: 'Ingest' }, { id: 'third', name: 'Ingest' }] } as unknown as GroupFlow;
		const { byGroup } = insightsFor({ findings, processors: [] } as unknown as AnalysisReport, flow);
		expect([...byGroup].map(([id, list]) => [id, list.map(f => f.id)])).toEqual([['first', ['warning-retries']], ['second', ['critical-second']], ['third', []]]);
		expect(worstOf(findings)).toBe('critical');
		expect(worstOf([])).toBeNull();
	});
});

describe('links from the details of a connection', () => {
	const flow = { processors: [{ id: 'p' }], ports: [], funnels: [], groups: [{ id: 'g' }], remoteGroups: [{ id: 'r' }], labels: [], connections: [] } as unknown as GroupFlow;

	it('lead to the component, or to the group it is drawn in', () => {
		expect(linkTarget(flow, { id: 'p', groupId: 'here' })).toBe('p');
		expect(linkTarget(flow, { id: 'port', groupId: 'g' })).toBe('g');
		expect(linkTarget(flow, { id: 'remote port', groupId: 'r' })).toBe('r');
		expect(linkTarget(flow, { id: 'gone', groupId: 'here' })).toBeNull();
	});

	it('that were kept from earlier are recognised when their component is gone', () => {
		const layout = { boxes: new Map([['p', { x: 0, y: 0, width: 10, height: 10 }]]), bounds: null };
		const withLabel = { ...flow, labels: [{ id: 'note', x: 100, y: 0, width: 50, height: 20, text: '' }] } as unknown as GroupFlow;
		expect(isHere(withLabel, layout, 'p')).toBe(true);
		expect(placeOf(withLabel, layout, 'note')).toEqual({ x: 125, y: 10 });
		expect(isHere(withLabel, layout, 'gone')).toBe(false);
	});
});
