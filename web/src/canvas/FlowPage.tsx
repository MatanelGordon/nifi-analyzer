import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { api } from '../api.js';
import { latestCompleted, useWorkspace } from '../app-context.js';
import { Empty, Failure, Notice } from '../components/feedback.js';
import { asSentence, clockWithSeconds } from '../format.js';
import { useResource } from '../hooks/use-resource.js';
import { linkTo, navigate } from '../hooks/use-route.js';
import { Icon } from '../icons.js';
import { RequestError } from '../request.js';
import type { Crumb } from '../types.js';
import { Canvas, cardOf } from './Canvas.js';
import { Details } from './details.js';
import { FindingsDock } from './FindingsDock.js';
import { isInView, layoutOf, type Covered, type Size } from './geometry.js';
import { insightsFor, NO_INSIGHTS } from './insights.js';
import { NavigateDock } from './NavigateDock.js';
import { isHere, placeOf } from './place.js';
import { useDrawerId } from './use-drawer-id.js';
import { useViewport } from './use-viewport.js';

const FLOW = { everyMs: 8000 };
const READABLE_SCALE = 0.75;
/** Width of the docks on the left and of the drawer on the right, which cover the canvas. */
const DOCK_WIDTH = 272;
const DRAWER_WIDTH = 428;
/** On a narrow screen the docks are smaller and the drawer comes from below. */
const NARROW_SCREEN = 900;
const NARROW_DOCK_WIDTH = 224;
const NARROW_DRAWER_SHARE = 0.6;

const coveredBy = (hasDrawer: boolean, screen: Size): Covered => (window.innerWidth <= NARROW_SCREEN
	? { left: NARROW_DOCK_WIDTH, right: 0, bottom: hasDrawer ? screen.height * NARROW_DRAWER_SHARE : 0 }
	: { left: DOCK_WIDTH, right: hasDrawer ? DRAWER_WIDTH : 0, bottom: 0 });

interface FlowPageProps { readonly groupId: string; readonly selected: string | null }

export function FlowPage({ groupId: addressedId, selected }: FlowPageProps): ReactElement {
	const { analyses } = useWorkspace();
	// “root” and the id of the top group mean the same. One name for it keeps the canvas in place when a link uses the other.
	const [rootId, setRootId] = useState<string | null>(null);
	const groupId = addressedId === rootId ? 'root' : addressedId;
	const { data: flow, error, updatedAt, reload } = useResource(`group:${groupId}`, (signal, isRepeat) => api.group(groupId, signal, isRepeat), FLOW);
	useEffect(() => {
		if (groupId === 'root' && flow) setRootId(flow.id);
	}, [groupId, flow]);

	const analysis = latestCompleted(analyses.data);
	const report = useResource(analysis ? `report:${analysis.id}` : null, signal => api.report(analysis?.id ?? '', signal));
	const viewport = useViewport();
	const layout = useMemo(() => (flow ? layoutOf(flow) : null), [flow]);
	const insights = useMemo(() => (flow && report.data ? insightsFor(report.data, flow) : NO_INSIGHTS), [flow, report.data]);
	const drawerId = useDrawerId(selected, flow?.groups.some(group => group.id === selected) ?? false);
	const hasDrawer = drawerId !== null;

	const { screen, view, fit, centerOn } = viewport;
	const latestView = useRef(view);
	useEffect(() => {
		latestView.current = view;
	});

	const open = useCallback((id: string) => navigate({ page: 'flow', groupId: id, selected: null }), []);
	const show = useCallback((id: string | null) => navigate({ page: 'flow', groupId, selected: id }, { replace: true }), [groupId]);

	// The view moves once per group, and when something is selected from outside the canvas.
	const shown = useRef<{ groupId: string; selected: string | null } | null>(null);
	const select = useCallback((id: string | null) => {
		shown.current = { groupId, selected: id };
		show(id);
	}, [groupId, show]);
	useEffect(() => {
		if (!flow || !layout || screen.width === 0) return;
		const before = shown.current;
		if (before?.groupId === groupId && before.selected === selected) return;
		shown.current = { groupId, selected };
		const target = selected ? placeOf(flow, layout, selected) : null;
		if (target) centerOn(target, Math.max(READABLE_SCALE, latestView.current.scale), coveredBy(true, screen));
		else if (before?.groupId !== groupId && layout.bounds) fit(layout.bounds, coveredBy(false, screen));
	}, [flow, layout, screen, groupId, selected, fit, centerOn]);

	/** Moves the view only when the place is off the screen or behind a panel. */
	const reveal = useCallback((id: string, isBehindDrawer: boolean) => {
		const place = flow && layout && placeOf(flow, layout, id);
		const covered = coveredBy(isBehindDrawer, screen);
		if (place && !isInView(place, latestView.current, screen, covered)) centerOn(place, undefined, covered);
	}, [flow, layout, screen, centerOn]);
	const onCardFocus = useCallback((id: string) => reveal(id, hasDrawer), [reveal, hasDrawer]);
	const revealed = useRef<string | null>(null);
	useEffect(() => {
		const isNew = drawerId !== revealed.current;
		revealed.current = drawerId;
		if (drawerId !== null && isNew) reveal(drawerId, true);
	}, [drawerId, reveal]);

	const close = (): void => {
		if (selected && document.activeElement?.closest('.drawer')) cardOf(selected)?.focus({ preventScroll: true });
		select(null);
	};
	const onKeyDown = (event: KeyboardEvent): void => {
		if (event.key === 'Escape' && selected) close();
	};

	const isEmpty = layout !== null && layout.bounds === null;
	const isGone = flow !== null && layout !== null && selected !== null && !isHere(flow, layout, selected);
	// Everything that stays in place comes before the canvas, which can hold a thousand buttons to tab through.
	return (
		<div className="flow-page" onKeyDown={onKeyDown}>
			{flow && <Breadcrumbs path={flow.path} />}
			{error && (
				<div className={flow ? 'canvas-alert' : 'canvas-note'}>
					<Failure error={flow && updatedAt ? `${asSentence(error.message)} This is the flow as it was at ${clockWithSeconds(updatedAt)}.` : error} onRetry={reload} />
					{error instanceof RequestError && error.status === 404 && <a className="button" {...linkTo({ page: 'flow', groupId: 'root', selected: null })}>Go to the main canvas</a>}
				</div>
			)}
			{isGone && !error && (
				<div className="canvas-alert">
					<Notice action={<button type="button" className="button small" onClick={() => select(null)}>Close</button>}>
						The component you are looking for is not here. It may have been moved or deleted.
					</Notice>
				</div>
			)}
			<div className="docks">
				{layout && <NavigateDock layout={layout} viewport={viewport} onFit={() => layout.bounds && fit(layout.bounds, coveredBy(hasDrawer, screen))} />}
				{layout && <FindingsDock groupId={groupId} analysis={analysis} report={report} />}
			</div>
			{flow && drawerId && <Details flow={flow} selected={drawerId} insights={insights} onSelect={show} onClose={close} onOpen={open} />}
			<Canvas
				flow={flow} layout={layout} isFailed={error !== null} viewport={viewport} insights={insights} selected={selected}
				onSelect={select} onOpen={open} onCardFocus={onCardFocus}
			/>
			{isEmpty && <div className="canvas-note"><Empty icon="flow" title="This process group is empty"><p>Nothing has been drawn here yet.</p></Empty></div>}
		</div>
	);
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
