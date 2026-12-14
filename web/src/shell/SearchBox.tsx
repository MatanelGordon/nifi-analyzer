import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { api } from '../api.js';
import { useDebounced } from '../hooks/use-debounced.js';
import { useResource } from '../hooks/use-resource.js';
import { navigate } from '../hooks/use-route.js';
import { Icon, type IconName } from '../icons.js';
import type { SearchHit } from '../types.js';

const TYPING_PAUSE_MS = 250;
const MAX_HITS = 30;

const KINDS: Readonly<Record<SearchHit['kind'], { readonly icon: IconName; readonly text: string }>> = {
	PROCESSOR: { icon: 'processor', text: 'Processor' },
	PROCESS_GROUP: { icon: 'group', text: 'Process group' },
	INPUT_PORT: { icon: 'inputPort', text: 'Input port' },
	OUTPUT_PORT: { icon: 'outputPort', text: 'Output port' },
	CONNECTION: { icon: 'flow', text: 'Connection' },
	FUNNEL: { icon: 'funnel', text: 'Funnel' },
	CONTROLLER_SERVICE: { icon: 'connect', text: 'Controller service' },
	REMOTE_GROUP: { icon: 'remote', text: 'Remote process group' },
	LABEL: { icon: 'info', text: 'Label' },
	PARAMETER: { icon: 'key', text: 'Parameter' },
};

/** NiFi has no place on the canvas for these two. */
const isOnCanvas = (hit: SearchHit): boolean => hit.kind !== 'CONTROLLER_SERVICE' && hit.kind !== 'PARAMETER';

export function SearchBox(): ReactElement {
	const [text, setText] = useState('');
	const [isOpen, setOpen] = useState(false);
	const [active, setActive] = useState(0);
	const listId = useId();
	const input = useRef<HTMLInputElement>(null);
	const wanted = useDebounced(text.trim(), TYPING_PAUSE_MS);
	const { data, error, isLoading } = useResource(wanted ? `search:${wanted}` : null, signal => api.search(wanted, signal));
	const hits = (data ?? []).filter(isOnCanvas).slice(0, MAX_HITS);

	useEffect(() => setActive(0), [data]);

	const open = (hit: SearchHit): void => {
		navigate({ page: 'flow', groupId: hit.groupId ?? 'root', selected: hit.id });
		setText('');
		setOpen(false);
		input.current?.blur();
	};
	const onKeyDown = (event: KeyboardEvent): void => {
		if (event.key === 'Escape') return input.current?.blur();
		if (event.key === 'Enter' && hits[active]) return open(hits[active]);
		const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
		if (step === 0 || hits.length === 0) return;
		event.preventDefault();
		setActive(current => (current + step + hits.length) % hits.length);
	};

	return (
		<div className="search" onBlur={event => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}>
			<Icon name="search" size={15} />
			<input
				ref={input} type="search" placeholder="Search the flow" aria-label="Search the flow" autoComplete="off" spellCheck={false}
				role="combobox" aria-expanded={isOpen && wanted !== ''} aria-controls={listId} aria-activedescendant={hits[active] ? `${listId}-${active}` : undefined}
				value={text} onFocus={() => setOpen(true)} onKeyDown={onKeyDown}
				onChange={event => {
					setText(event.target.value);
					setOpen(true);
				}}
			/>
			{isOpen && wanted && (
				<div className="search-results" tabIndex={-1}>
					{error && <p className="search-note">{error.message}</p>}
					{!error && hits.length === 0 && <p className="search-note">{isLoading ? 'Searching' : `Nothing matches “${wanted}”.`}</p>}
					<ul id={listId} role="listbox" aria-label="Search results">
						{hits.map((hit, index) => (
							<li
								key={`${hit.kind}:${hit.id}`} id={`${listId}-${index}`} role="option" aria-selected={index === active}
								className="search-hit" onPointerEnter={() => setActive(index)} onClick={() => open(hit)}
							>
								<Icon name={KINDS[hit.kind].icon} size={16} />
								<span className="search-hit-name">{hit.name || KINDS[hit.kind].text}</span>
								<span className="search-hit-place">{hit.groupName ?? ''}</span>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
