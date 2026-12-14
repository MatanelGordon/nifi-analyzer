import { memo, type KeyboardEvent, type ReactElement } from 'react';
import { Loading } from '../components/feedback.js';
import type { GroupFlow } from '../types.js';
import { FunnelCard, GroupCard, PortCard, ProcessorCard, RemoteCard } from './cards.js';
import { ConnectionLabels, ConnectionLines } from './connections.js';
import type { Layout } from './geometry.js';
import type { Insights } from './insights.js';
import type { Viewport } from './use-viewport.js';

/** Below this the numbers are too small to read, so the cards only show their name and state. */
const FAR_SCALE = 0.62;
const GRID_PX = 14;
const PAN_PX = 120;
const ZOOM_STEP = 1.3;
const PAN_KEYS: Readonly<Record<string, readonly [number, number]>> = {
	ArrowLeft: [PAN_PX, 0], ArrowRight: [-PAN_PX, 0], ArrowUp: [0, PAN_PX], ArrowDown: [0, -PAN_PX],
};
const ZOOM_KEYS: Readonly<Record<string, number>> = { '+': ZOOM_STEP, '=': ZOOM_STEP, '-': 1 / ZOOM_STEP };

/** The card or label of a component, to give it the focus. */
export const cardOf = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`.canvas [data-id="${CSS.escape(id)}"]`);

interface CanvasProps extends Omit<WorldProps, 'flow' | 'layout'> {
	/** Null while the group loads. The canvas stays, because the viewport measures it. */
	readonly flow: GroupFlow | null;
	readonly layout: Layout | null;
	readonly isFailed: boolean;
	readonly viewport: Viewport;
	/** Someone went to a component with the keyboard, so it may not be on the screen yet. */
	readonly onCardFocus: (id: string) => void;
}
interface WorldProps {
	readonly flow: GroupFlow;
	readonly layout: Layout;
	readonly insights: Insights;
	readonly selected: string | null;
	readonly onSelect: (id: string | null) => void;
	readonly onOpen: (groupId: string) => void;
}

export function Canvas({ flow, layout, isFailed, viewport, onCardFocus, ...rest }: CanvasProps): ReactElement {
	const { view, isGliding, handlers, ref, pan, zoom } = viewport;
	const isFar = view.scale < FAR_SCALE;
	const grid = GRID_PX * (isFar ? 4 : 1) * view.scale;
	const onKeyDown = (event: KeyboardEvent): void => {
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const [step, factor] = [PAN_KEYS[event.key], ZOOM_KEYS[event.key]];
		if (step) pan(...step);
		if (factor) zoom(factor);
		if (step || factor) event.preventDefault();
	};
	return (
		<div
			ref={ref} className={`canvas ${flow && isFailed ? 'stale' : ''}`} {...handlers} onClick={() => rest.onSelect(null)}
			tabIndex={0} role="group" aria-label="Canvas. The arrow keys move it, plus and minus zoom." onKeyDown={onKeyDown}
			onFocus={({ target }) => {
				const { id } = target.dataset;
				if (id && target.matches(':focus-visible')) onCardFocus(id);
			}}
			style={{ backgroundSize: `${grid}px ${grid}px`, backgroundPosition: `${view.x}px ${view.y}px` }}
		>
			{flow && layout
				? (
					<div
						className={`world ${isGliding ? 'gliding' : ''} ${isFar ? 'far' : ''}`}
						style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
					>
						<World flow={flow} layout={layout} {...rest} />
					</div>
				)
				: !isFailed && <Loading>Reading the flow</Loading>}
		</div>
	);
}

/** Kept apart from the view, so that panning a large flow does not render every card again. */
const World = memo(function World({ flow, layout, insights, selected, onSelect, onOpen }: WorldProps): ReactElement {
	const lines = { connections: flow.connections, boxes: layout.boxes, selected, highlighted: insights.byConnection, onSelect };
	return (
		<>
			{flow.labels.map(label => (
				<div key={label.id} className={`label ${label.id === selected ? 'selected' : ''}`} style={{ transform: `translate(${label.x}px, ${label.y}px)`, width: label.width, height: label.height }}>{label.text}</div>
			))}
			<ConnectionLines {...lines} />
			{flow.funnels.map(funnel => <FunnelCard key={funnel.id} {...funnel} isSelected={funnel.id === selected} onSelect={onSelect} />)}
			{flow.ports.map(port => (
				<PortCard key={port.id} port={port} isSelected={port.id === selected} findings={insights.byComponent.get(port.id)} onSelect={onSelect} onOpen={onOpen} />
			))}
			{flow.remoteGroups.map(remote => <RemoteCard key={remote.id} remote={remote} isSelected={remote.id === selected} onSelect={onSelect} />)}
			{flow.groups.map(group => (
				<GroupCard key={group.id} group={group} isSelected={group.id === selected} findings={insights.byGroup.get(group.id)} onSelect={onSelect} onOpen={onOpen} />
			))}
			{flow.processors.map(processor => (
				<ProcessorCard
					key={processor.id} processor={processor} isSelected={processor.id === selected} load={insights.load.get(processor.id)}
					findings={insights.byComponent.get(processor.id)} onSelect={onSelect} onOpen={onOpen}
				/>
			))}
			<ConnectionLabels {...lines} />
		</>
	);
});
