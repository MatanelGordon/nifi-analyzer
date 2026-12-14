import { useCallback, useEffect, useMemo, useRef, type ReactElement } from 'react';
import { api, RequestError } from '../api.js';
import { latestCompleted, useWorkspace } from '../app-context.js';
import { Empty, Failure } from '../components/feedback.js';
import { useResource } from '../hooks/use-resource.js';
import { linkTo, navigate } from '../hooks/use-route.js';
import { Icon } from '../icons.js';
import type { Crumb, GroupFlow } from '../types.js';
import { Canvas } from './Canvas.js';
import { Details } from './details.js';
import { FindingsDock } from './FindingsDock.js';
import { centerOf, layoutOf, routeOf, type Layout } from './geometry.js';
import { insightsFor, NO_INSIGHTS } from './insights.js';
import { NavigateDock } from './NavigateDock.js';
import { useViewport } from './use-viewport.js';

const FLOW_EVERY_MS = 8000;
const READABLE_SCALE = 0.75;
/** Width of the docks on the left and of the drawer on the right, which cover the canvas. */
const DOCK_WIDTH = 272;
const DRAWER_WIDTH = 428;
const NARROW_SCREEN = 900;

/** Nothing covers the canvas on a narrow screen: there the panels take their own space. */
const coveredBy = (hasDrawer: boolean): { left: number; right: number } =>
	(window.innerWidth < NARROW_SCREEN ? { left: 0, right: 0 } : { left: DOCK_WIDTH, right: hasDrawer ? DRAWER_WIDTH : 0 });

interface FlowPageProps { readonly groupId: string; readonly selected: string | null }

export function FlowPage({ groupId, selected }: FlowPageProps): ReactElement {
	const { analyses } = useWorkspace();
	const { data: flow, error, reload } = useResource(`group:${groupId}`, signal => api.group(groupId, signal), FLOW_EVERY_MS);
	const analysis = latestCompleted(analyses.data);
	const { data: report } = useResource(analysis ? `report:${analysis.id}` : null, signal => api.report(analysis?.id ?? '', signal));
	const viewport = useViewport();
	const layout = useMemo(() => (flow ? layoutOf(flow) : null), [flow]);
	const insights = useMemo(() => (flow && report ? insightsFor(report, flow) : NO_INSIGHTS), [flow, report]);

	const { screen, view, fit, centerOn } = viewport;
	const latestView = useRef(view);
	useEffect(() => {
		latestView.current = view;
	});

	const fitAll = (): void => {
		if (layout?.bounds) fit(layout.bounds, coveredBy(selected !== null));
	};
	const open = useCallback((id: string) => navigate({ page: 'flow', groupId: id, selected: null }), []);

	// The view moves once per group, and when something is selected from outside the canvas.
	const shown = useRef<{ groupId: string; selected: string | null } | null>(null);
	const select = useCallback((id: string | null) => {
		shown.current = { groupId, selected: id };
		navigate({ page: 'flow', groupId, selected: id }, { replace: true });
		const target = id && flow && layout ? pointOf(flow, layout, id) : null;
		const { x, scale } = latestView.current;
		if (target && x + target.x * scale > screen.width - coveredBy(true).right) centerOn(target, undefined, coveredBy(true));
	}, [groupId, flow, layout, screen.width, centerOn]);

	useEffect(() => {
		if (!flow || !layout || screen.width === 0) return;
		const before = shown.current;
		if (before?.groupId === groupId && before.selected === selected) return;
		shown.current = { groupId, selected };
		const target = selected ? pointOf(flow, layout, selected) : null;
		if (target) centerOn(target, Math.max(READABLE_SCALE, latestView.current.scale), coveredBy(true));
		else if (before?.groupId !== groupId && layout.bounds) fit(layout.bounds, coveredBy(false));
	}, [flow, layout, screen.width, groupId, selected, fit, centerOn]);

	const selectFromDrawer = (id: string | null): void => {
		if (id === null) return select(null);
		navigate({ page: 'flow', groupId, selected: id }, { replace: true });
	};

	const isEmpty = layout !== null && layout.bounds === null;
	return (
		<div className="flow-page">
			<Canvas flow={flow} layout={layout} isFailed={error !== null} viewport={viewport} insights={insights} selected={selected} onSelect={select} onOpen={open} />
			{isEmpty && <div className="canvas-note"><Empty icon="flow" title="This process group is empty"><p>Nothing has been drawn here yet.</p></Empty></div>}
			{error && (
				<div className={flow ? 'canvas-alert' : 'canvas-note'}>
					<Failure error={error} onRetry={reload} />
					{error instanceof RequestError && error.status === 404 && <a className="button" {...linkTo({ page: 'flow', groupId: 'root', selected: null })}>Go to the main canvas</a>}
				</div>
			)}
			{layout && (
				<div className="docks">
					<NavigateDock layout={layout} viewport={viewport} onFit={fitAll} />
					<FindingsDock groupId={flow?.id ?? groupId} analysis={analysis} report={report} />
				</div>
			)}
			{flow && selected && <Details flow={flow} selected={selected} insights={insights} onSelect={selectFromDrawer} onOpen={open} />}
			{flow && <Breadcrumbs path={flow.path} />}
		</div>
	);
}

function pointOf(flow: GroupFlow, layout: Layout, id: string): { x: number; y: number } | null {
	const box = layout.boxes.get(id);
	if (box) return centerOf(box);
	const connection = flow.connections.find(candidate => candidate.id === id);
	return connection ? routeOf(connection, layout.boxes)?.label ?? null : null;
}

function Breadcrumbs({ path }: { readonly path: readonly Crumb[] }): ReactElement {
	return (
		<nav className="crumbs" aria-label="Process group path">
			<ol>
				{path.map((crumb, index) => {
					const isLast = index === path.length - 1;
					return (
						<li key={crumb.id}>
							{index > 0 && <Icon name="chevronRight" size={12} />}
							{isLast
								? <span aria-current="page">{crumb.name}</span>
								: <a {...linkTo({ page: 'flow', groupId: index === 0 ? 'root' : crumb.id, selected: null })}>{crumb.name}</a>}
						</li>
					);
				})}
			</ol>
		</nav>
	);
}
