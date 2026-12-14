import type { ReactElement } from 'react';
import { Icon, type IconName } from '../icons.js';
import type { RunStatus, Severity } from '../types.js';

export const STATUS_ICONS: Readonly<Record<RunStatus, IconName>> = {
	Running: 'running', Stopped: 'stopped', Invalid: 'invalid', Disabled: 'disabled', Validating: 'validating', Unknown: 'info',
};

export function RunStatusLabel({ status }: { readonly status: RunStatus }): ReactElement {
	return <span className={`state ${status.toLowerCase()}`}><Icon name={STATUS_ICONS[status]} size={13} />{status}</span>;
}

/** The database stores the status as text, so anything could be in there. */
export function toRunStatus(text: string): RunStatus {
	return text in STATUS_ICONS ? text as RunStatus : 'Unknown';
}

const SEVERITY: Readonly<Record<Severity, { readonly icon: IconName; readonly text: string; readonly tone: string }>> = {
	critical: { icon: 'invalid', text: 'Critical', tone: 'critical' },
	warning: { icon: 'invalid', text: 'Warning', tone: 'warning' },
	info: { icon: 'info', text: 'Good to know', tone: 'info' },
};

export function SeverityLabel({ severity }: { readonly severity: Severity }): ReactElement {
	const { icon, text, tone } = SEVERITY[severity];
	return <span className={`state ${tone}`}><Icon name={icon} size={14} />{text}</span>;
}
