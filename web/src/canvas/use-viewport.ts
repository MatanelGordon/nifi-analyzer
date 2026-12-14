import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { centerView, fitView, zoomAt, type Box, type Covered, type Size, type View } from './geometry.js';
import type { Point } from '../types.js';

const DRAG_THRESHOLD_PX = 4;
const WHEEL_SPEED = 0.0016;
const MAX_WHEEL_DELTA = 120;
const GLIDE_MS = 260;

export interface Viewport {
	readonly ref: RefObject<HTMLDivElement | null>;
	readonly view: View;
	readonly screen: Size;
	/** True while the view moves on its own, as opposed to following the pointer. */
	readonly isGliding: boolean;
	readonly zoom: (factor: number) => void;
	readonly pan: (dx: number, dy: number) => void;
	readonly fit: (box: Box, covered?: Covered) => void;
	readonly centerOn: (point: Point, scale?: number, covered?: Covered) => void;
	readonly handlers: {
		readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
		readonly onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
		readonly onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
		readonly onPointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
		readonly onClickCapture: (event: MouseEvent) => void;
	};
}

interface Drag { readonly pointerId: number; readonly start: Point; readonly view: View; readonly isMoving: boolean }

export function useViewport(): Viewport {
	const ref = useRef<HTMLDivElement>(null);
	const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
	const [screen, setScreen] = useState<Size>({ width: 0, height: 0 });
	const [isGliding, setGliding] = useState(false);
	const drag = useRef<Drag | null>(null);
	const hasDragged = useRef(false);
	const glideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

	const glide = useCallback((next: (view: View) => View) => {
		setGliding(true);
		clearTimeout(glideTimer.current);
		glideTimer.current = setTimeout(() => setGliding(false), GLIDE_MS);
		setView(next);
	}, []);
	useEffect(() => () => clearTimeout(glideTimer.current), []);

	useEffect(() => {
		const element = ref.current;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => entry && setScreen({ width: entry.contentRect.width, height: entry.contentRect.height }));
		observer.observe(element);
		// React's own wheel listener cannot stop the page from zooming along.
		const onWheel = (event: WheelEvent): void => {
			event.preventDefault();
			const box = element.getBoundingClientRect();
			const delta = Math.max(-MAX_WHEEL_DELTA, Math.min(MAX_WHEEL_DELTA, event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 30 : event.deltaY));
			const speed = event.ctrlKey ? WHEEL_SPEED * 5 : WHEEL_SPEED;
			setView(current => zoomAt(current, Math.exp(-delta * speed), { x: event.clientX - box.left, y: event.clientY - box.top }));
		};
		element.addEventListener('wheel', onWheel, { passive: false });
		return () => {
			observer.disconnect();
			element.removeEventListener('wheel', onWheel);
		};
	}, []);

	const sizeNow = (): Size => ({ width: ref.current?.clientWidth ?? 0, height: ref.current?.clientHeight ?? 0 });
	const zoom = useCallback((factor: number) => {
		const { width, height } = sizeNow();
		glide(current => zoomAt(current, factor, { x: width / 2, y: height / 2 }));
	}, [glide]);
	const pan = useCallback((dx: number, dy: number) => glide(current => ({ ...current, x: current.x + dx, y: current.y + dy })), [glide]);
	const fit = useCallback<Viewport['fit']>((box, covered) => glide(() => fitView(box, sizeNow(), covered)), [glide]);
	const centerOn = useCallback<Viewport['centerOn']>(
		(point, scale, covered) => glide(current => centerView(point, scale ?? current.scale, sizeNow(), covered)), [glide]
	);

	return {
		ref, view, screen, isGliding, zoom, pan, fit, centerOn,
		handlers: {
			onPointerDown: event => {
				if (event.button !== 0) return;
				hasDragged.current = false;
				drag.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, view, isMoving: false };
			},
			onPointerMove: event => {
				const current = drag.current;
				if (!current || current.pointerId !== event.pointerId) return;
				// The button was let go over a panel, which the canvas does not hear about.
				if (event.buttons === 0) return void (drag.current = null);
				const [dx, dy] = [event.clientX - current.start.x, event.clientY - current.start.y];
				if (!current.isMoving) {
					if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
					event.currentTarget.setPointerCapture(event.pointerId);
					hasDragged.current = true;
					drag.current = { ...current, isMoving: true };
				}
				setView({ ...current.view, x: current.view.x + dx, y: current.view.y + dy });
			},
			onPointerUp: () => void (drag.current = null),
			onPointerCancel: () => void (drag.current = null),
			onClickCapture: event => {
				// Letting go after a drag also counts as a click, which would change the selection.
				if (!hasDragged.current) return;
				hasDragged.current = false;
				event.stopPropagation();
			},
		},
	};
}
