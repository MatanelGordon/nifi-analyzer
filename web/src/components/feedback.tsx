import type { ReactElement, ReactNode } from 'react';
import { Icon, type IconName } from '../icons.js';

type Tone = 'info' | 'error' | 'warning' | 'good';
const TONE_ICONS: Readonly<Record<Tone, IconName>> = { info: 'info', error: 'critical', warning: 'invalid', good: 'check' };

interface NoticeProps { readonly tone?: Tone; readonly children: ReactNode; readonly action?: ReactNode }

export function Notice({ tone = 'info', children, action }: NoticeProps): ReactElement {
	return (
		<div className={`notice ${tone}`} role={tone === 'error' ? 'alert' : undefined}>
			<Icon name={TONE_ICONS[tone]} />
			<div className="notice-body">{children}</div>
			{action}
		</div>
	);
}

interface FailureProps { readonly error: Error | string | null; readonly onRetry?: (() => void) | undefined }

export function Failure({ error, onRetry }: FailureProps): ReactElement | null {
	if (!error) return null;
	return (
		<Notice tone="error" action={onRetry && <button type="button" className="button small" onClick={onRetry}>Try again</button>}>
			{typeof error === 'string' ? error : error.message}
		</Notice>
	);
}

interface EmptyProps { readonly icon: IconName; readonly title: string; readonly children?: ReactNode }

export function Empty({ icon, title, children }: EmptyProps): ReactElement {
	return (
		<div className="empty">
			<Icon name={icon} size={34} />
			<h2>{title}</h2>
			{children}
		</div>
	);
}

export function Loading({ children = 'Loading' }: { readonly children?: ReactNode }): ReactElement {
	return (
		<div className="empty" role="status">
			<Icon name="validating" size={22} className="spin" />
			<p>{children}</p>
		</div>
	);
}
