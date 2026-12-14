import type { AnalysisReport, Crumb, Finding, GroupFlow, Severity } from '../types.js';

/** What the latest analysis says about the components on one canvas. */
export interface Insights {
	readonly byComponent: ReadonlyMap<string, readonly Finding[]>;
	readonly byConnection: ReadonlyMap<string, readonly Finding[]>;
	/** Findings anywhere inside a group, by the group's id. */
	readonly byGroup: ReadonlyMap<string, readonly Finding[]>;
	/** Share of the task time that was used, 0 to 1, by processor id. */
	readonly load: ReadonlyMap<string, number>;
}

export const NO_INSIGHTS: Insights = { byComponent: new Map(), byConnection: new Map(), byGroup: new Map(), load: new Map() };

export const pathText = (path: readonly Crumb[]): string => path.map(crumb => crumb.name).join(' / ');

export function insightsFor(report: AnalysisReport, flow: GroupFlow): Insights {
	const here = pathText(flow.path);
	return {
		byComponent: groupBy(report.findings, finding => finding.component.id),
		byConnection: groupBy(report.findings, finding => finding.connectionId),
		byGroup: new Map(flow.groups.map(group => {
			const path = `${here} / ${group.name}`;
			return [group.id, report.findings.filter(({ component }) =>
				component.groupId === group.id || component.groupPath === path || component.groupPath.startsWith(`${path} / `))];
		})),
		load: new Map(report.processors.map(processor => [processor.id, processor.load])),
	};
}

function groupBy(findings: readonly Finding[], keyOf: (finding: Finding) => string | null): ReadonlyMap<string, readonly Finding[]> {
	const groups = new Map<string, Finding[]>();
	for (const finding of findings) {
		const key = keyOf(finding);
		if (key !== null) groups.set(key, [...(groups.get(key) ?? []), finding]);
	}
	return groups;
}

const RANK: Readonly<Record<Severity, number>> = { critical: 0, warning: 1, info: 2 };
export const worstOf = (findings: readonly Finding[]): Severity | null =>
	findings.map(finding => finding.severity).toSorted((a, b) => RANK[a] - RANK[b])[0] ?? null;
