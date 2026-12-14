import { describe, expect, it } from 'vitest';
import { snippetsFor } from '../src/connect/snippets.js';
import { insightsFor, worstOf } from '../src/canvas/insights.js';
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
	const finding = (severity: Finding['severity'], groupId: string, groupPath: string): Finding => ({
		id: `${severity}-${groupId}`, severity, kind: 'errors', title: '', detail: '', advice: '', connectionId: null,
		component: { id: `p-${groupId}`, name: '', type: '', groupId, groupPath },
	});

	it('count for every group around the component, but not for one with a similar name', () => {
		const findings = [finding('warning', 'deep', 'NiFi Flow / Deliver / Retries'), finding('critical', 'other', 'NiFi Flow / Deliver 2')];
		const flow = { path: [{ id: 'root', name: 'NiFi Flow' }], groups: [{ id: 'deliver', name: 'Deliver' }] } as unknown as GroupFlow;
		const { byGroup } = insightsFor({ findings, processors: [] } as unknown as AnalysisReport, flow);
		expect(byGroup.get('deliver')?.map(f => f.id)).toEqual(['warning-deep']);
		expect(worstOf(findings)).toBe('critical');
		expect(worstOf([])).toBeNull();
	});
});

describe('instructions for AI clients', () => {
	it('contain the address and the key, and valid JSON', () => {
		const snippets = snippetsFor('http://app:3000/mcp', 'nifi_key');
		for (const { code } of snippets) expect(code).toContain('nifi_key');
		for (const { code } of snippets.filter(snippet => snippet.code.startsWith('{'))) expect(() => JSON.parse(code)).not.toThrow();
	});
});
