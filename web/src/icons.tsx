import type { ReactElement } from 'react';

/** Drawn on a 24 × 24 grid. `fill` icons mark states, as in NiFi; `line` icons are for controls. */
const FILL = {
	running: 'M7 4.5v15l12.5-7.5z',
	stopped: 'M5.5 5.5h13v13h-13z',
	invalid: 'M12 3 1.8 20.5h20.4zM11 9.5h2v5.5h-2zm0 7h2v2h-2z',
	critical: 'M8 2h8l6 6v8l-6 6H8l-6-6V8zm3 4.5v7h2v-7zm0 9v2.2h2v-2.200z',
	disabled: 'M13.6 2 6.3 11.2l2.8 2.8H11l-1 3.6 2.9-.2 5.3-6.9h-5.1zM3.3 2.6 2 3.9l18.1 18.1 1.3-1.3z',
	threads: 'M3 3h5v5H3zm6.500 0h5v5h-5zM16 3h5v5h-5zM3 9.500h5v5H3zm6.500 0h5v5h-5zM16 9.500h5v5h-5zM3 16h5v5H3zm6.500 0h5v5h-5zM16 16h5v5h-5z',
	queue: 'M3 4h18v3H3zm0 4.700h18v3H3zm0 4.700h18v3H3zm0 4.700h18v3H3z',
	nodes: 'M12 2.500 7.500 5v5L12 12.500 16.500 10V5zM6.500 12 2 14.500v5L6.500 22l4.500-2.500v-5zm11 0L13 14.500v5l4.500 2.500 4.500-2.500v-5z',
	drop: 'M11.2 1.5c-.9 2.600-3 5.100-4.800 7.600C4.700 11.500 3.500 13.700 3.500 15.700a7.700 7.700 0 0 0 7.700 7.300V18h3v-3h4.700c-.2-1.900-1.300-3.800-2.800-5.900-1.800-2.500-3.900-5-4.900-7.600zM12.200 19h2v2.500h-2zm3-3h2.500v2H15.200zm0 3h2v1.600l-2 1.200zm3.500-3H20c0 .8-.3 1.500-.6 2h-.7z',
	group: 'M3 4h8v7H3zm10 0h8v7h-8zM3 13h8v7H3zm10 0h8v7h-8z',
	processor: 'M4 5h4v4H4zm6 1h10v2H10zM4 10.500h4v4H4zm6 1h10v2H10zM4 16h4v4H4zm6 1h10v2H10z',
	inputPort: 'M3 3h18v18h-7v-2h5V5H5v14h5v2H3zm8 5h2v6h3l-4 4.500L8 14h3z',
	outputPort: 'M3 3h18v18H3zm2 2v14h14V5zm7 2 4 4.500h-3V17h-2v-5.500H8z',
	funnel: 'M3 4h18l-7 8.500V20h-4v-7.500z',
	remote: 'M18.500 10.200A6.500 6.500 0 0 0 6.100 9 5 5 0 0 0 7 19h11a4.500 4.500 0 0 0 .5-8.800z',
	validating: 'M12 3a9 9 0 1 0 9 9h-2.500A6.500 6.500 0 1 1 12 5.500z',
} as const;

const LINE = {
	analyze: 'M4 20V10m5.300 10V4m5.400 16v-7M20 20V7',
	query: 'M4 6c0-1.700 3.600-3 8-3s8 1.300 8 3-3.600 3-8 3-8-1.300-8-3zm0 0v12c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3',
	changes: 'M4 12.500 9 17.500 20 6.500',
	connect: 'M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0zm6 9v4',
	flow: 'M3 4h7v5H3zm11 11h7v5h-7zM6.500 9v8.500H14',
	refresh: 'M20 5v5h-5M4 19v-5h5M5.500 9.500A7 7 0 0 1 17.600 7L20 10M4 14l2.400 3a7 7 0 0 0 12.100-2.500',
	search: 'M10.500 4a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13zm4.800 11.300L20.500 20.500',
	plus: 'M12 5v14M5 12h14',
	minus: 'M5 12h14',
	fit: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
	actual: 'M5 8l2.500-2v12m9-10 2.500-2v12M12.500 9.500v.1m0 5v.1',
	check: 'M4.500 12.500 9.500 17.500 19.500 7',
	close: 'M6 6l12 12M18 6 6 18',
	download: 'M12 4v11m-4.500-4.500L12 15l4.500-4.500M4 20h16',
	copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
	key: 'M15 9a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm-1 3 7 7m-2.500-2.500L16 19',
	moon: 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z',
	sun: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm0-5.500v2m0 15v2m9.500-9.500h-2m-15 0h-2m16.200-6.700-1.400 1.400M6.700 17.300l-1.400 1.400m0-13.400 1.400 1.400m10.600 10.600 1.400 1.400',
	signOut: 'M14 4h6v16h-6M11 16l-4-4 4-4m-4 4h9',
	chevronDown: 'M6 9l6 6 6-6',
	chevronRight: 'M9 6l6 6-6 6',
	external: 'M14 4h6v6m0-6-9 9M18 14v6H4V6h6',
	info: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm0 8v5.500m0-9v.2',
	trash: 'M4 7h16M9 7V4h6v3m-8.500 0 1 13h9l1-13M10 11v5.500m4-5.500v5.500',
	clock: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm0 4v5.500l3.500 2',
	arrowUp: 'M12 20V5m-6 6 6-6 6 6',
	modified: 'M12 4v16M5 8l14 8M19 8 5 16',
	locate: 'M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0-5v3m0 14v3M2 12h3m14 0h3',
} as const;

export type IconName = keyof typeof FILL | keyof typeof LINE;

interface IconProps { readonly name: IconName; readonly size?: number; readonly className?: string; readonly label?: string }

export function Icon({ name, size = 16, className = '', label }: IconProps): ReactElement {
	const accessible = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true };
	return (
		<svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 24 24" {...accessible}>
			<IconShape name={name} />
		</svg>
	);
}

/** Only the shape, for icons inside the canvas. */
export function IconShape({ name }: { readonly name: IconName }): ReactElement {
	return name in FILL
		? <path d={FILL[name as keyof typeof FILL]} fill="currentColor" fillRule="evenodd" />
		: <path d={LINE[name as keyof typeof LINE]} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />;
}
