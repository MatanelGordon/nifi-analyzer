import type { AnalysisReport, Finding, GroupFlow, Severity } from '../types.js';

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

export function insightsFor(report: AnalysisReport, flow: GroupFlow): Insights {
	return {
		byComponent: groupBy(report.findings, finding => finding.component.id),
		byConnection: groupBy(report.findings, finding => finding.connectionId),
		byGroup: new Map(flow.groups.map(group => [group.id, report.findings.filter(finding => finding.groupIds.includes(group.id))])),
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
