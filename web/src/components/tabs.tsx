import { useId, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { count } from '../format.js';

export interface TabInfo<K extends string> { readonly key: K; readonly label: string; readonly count?: number | undefined }

interface TabsProps<K extends string> {
	readonly label: string;
	readonly tabs: ReadonlyArray<TabInfo<K>>;
	readonly selected: K;
	readonly onSelect: (key: K) => void;
	readonly children: ReactNode;
}

const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1 };

export function Tabs<K extends string>({ label, tabs, selected, onSelect, children }: TabsProps<K>): ReactElement {
	const id = useId();
	const move = (event: KeyboardEvent<HTMLDivElement>): void => {
		const step = STEPS[event.key];
		if (!step) return;
		event.preventDefault();
		const index = (tabs.findIndex(tab => tab.key === selected) + step + tabs.length) % tabs.length;
		const next = tabs[index];
		if (!next) return;
		onSelect(next.key);
		document.getElementById(`${id}-${next.key}`)?.focus();
	};
	return (
		<>
			<div className="tabs" role="tablist" aria-label={label} onKeyDown={move}>
				{tabs.map(tab => (
					<button
						key={tab.key} id={`${id}-${tab.key}`} type="button" role="tab" className="tab"
						aria-selected={tab.key === selected} aria-controls={`${id}-panel`} tabIndex={tab.key === selected ? 0 : -1}
						onClick={() => onSelect(tab.key)}
					>
						{tab.label}
						{tab.count !== undefined && <span className="count">{count(tab.count)}</span>}
					</button>
				))}
			</div>
			<div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${selected}`}>{children}</div>
		</>
	);
}
