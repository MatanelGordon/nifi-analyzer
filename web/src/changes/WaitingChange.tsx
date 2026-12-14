import type { ReactElement } from 'react';
import { plural } from '../format.js';
import { linkTo } from '../hooks/use-route.js';
import { Icon } from '../icons.js';
import type { ChangeRequest } from '../types.js';

/** Shown on every page, because the AI client is waiting for an answer. */
export function WaitingChange({ change, others }: { readonly change: ChangeRequest; readonly others: number }): ReactElement {
	const [first] = change.steps;
	const more = change.steps.length - 1;
	return (
		<section className="waiting-banner" aria-live="polite">
			<Icon name="clock" size={18} />
			<p>
				<strong>{change.requestedBy} asks to change NiFi.</strong>{' '}
				{first?.summary}{more > 0 && ` and ${plural(more, 'more step')}`}{others > 0 && ` (${plural(others, 'more request')})`}
			</p>
			<a className="button small" {...linkTo({ page: 'changes' })}>Review</a>
		</section>
	);
}
