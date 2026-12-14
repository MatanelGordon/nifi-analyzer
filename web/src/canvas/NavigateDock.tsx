import type { ReactElement } from 'react';
import { Icon } from '../icons.js';
import { boundsOf, centerOf, type Box, type Layout } from './geometry.js';
import type { Viewport } from './use-viewport.js';

const MAP = { width: 232, height: 132, padding: 6 };
const ZOOM_STEP = 1.3;

interface NavigateDockProps { readonly layout: Layout; readonly viewport: Viewport; readonly onFit: () => void }

export function NavigateDock({ layout, viewport, onFit }: NavigateDockProps): ReactElement {
	const { zoom, centerOn, view } = viewport;
	return (
		<section className="dock" aria-label="Navigate">
			<h3 className="dock-title"><Icon name="locate" size={15} />Navigate<span className="dock-scale">{Math.round(view.scale * 100)}%</span></h3>
			<div className="dock-buttons">
				<button type="button" className="dock-button" onClick={() => zoom(ZOOM_STEP)} aria-label="Zoom in" title="Zoom in"><Icon name="plus" /></button>
				<button type="button" className="dock-button" onClick={() => zoom(1 / ZOOM_STEP)} aria-label="Zoom out" title="Zoom out"><Icon name="minus" /></button>
				<button type="button" className="dock-button" onClick={onFit} aria-label="Show everything" title="Show everything"><Icon name="fit" /></button>
				<button type="button" className="dock-button" onClick={() => zoom(1 / view.scale)} aria-label="Actual size" title="Actual size"><Icon name="actual" /></button>
			</div>
			<Overview layout={layout} viewport={viewport} onPick={point => centerOn(point)} />
		</section>
	);
}

/** The bird's-eye view: a click moves the canvas there. */
function Overview({ layout, viewport, onPick }: { readonly layout: Layout; readonly viewport: Viewport; readonly onPick: (point: { x: number; y: number }) => void }): ReactElement | null {
	const { view, screen } = viewport;
	if (!layout.bounds || screen.width === 0) return null;
	const visible: Box = { x: -view.x / view.scale, y: -view.y / view.scale, width: screen.width / view.scale, height: screen.height / view.scale };
	const world = boundsOf([layout.bounds, visible]) ?? visible;
	const scale = Math.min((MAP.width - 2 * MAP.padding) / world.width, (MAP.height - 2 * MAP.padding) / world.height);
	const middle = centerOf(world);
	const toMap = (box: Box): Box => ({
		x: MAP.width / 2 + (box.x - middle.x) * scale, y: MAP.height / 2 + (box.y - middle.y) * scale, width: box.width * scale, height: box.height * scale,
	});
	return (
		<svg
			className="overview" width={MAP.width} height={MAP.height} aria-hidden="true"
			onClick={event => {
				const area = event.currentTarget.getBoundingClientRect();
				onPick({
					x: middle.x + (event.clientX - area.left - MAP.width / 2) / scale,
					y: middle.y + (event.clientY - area.top - MAP.height / 2) / scale,
				});
			}}
		>
			{[...layout.boxes].map(([id, box]) => {
				const { width, height, ...position } = toMap(box);
				return <rect key={id} className="overview-box" {...position} width={Math.max(2, width)} height={Math.max(1.5, height)} />;
			})}
			<rect className="overview-view" {...toMap(visible)} />
		</svg>
	);
}
