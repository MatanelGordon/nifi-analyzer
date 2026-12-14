import type { IconName } from '../icons.js';
import type { ProcessGroup } from '../types.js';

interface VersionState { readonly icon: IconName; readonly text: string }

const STATES: Readonly<Record<string, VersionState>> = {
	UP_TO_DATE: { icon: 'changes', text: 'up to date' },
	STALE: { icon: 'arrowUp', text: 'a newer version is available' },
	LOCALLY_MODIFIED: { icon: 'modified', text: 'changed here' },
	LOCALLY_MODIFIED_AND_STALE: { icon: 'critical', text: 'changed here, and a newer version is available' },
	SYNC_FAILURE: { icon: 'info', text: 'NiFi could not reach the registry' },
};

/** Like NiFi, one shape for each state of a group that is under version control. */
export const versionState = ({ state }: NonNullable<ProcessGroup['version']>): VersionState =>
	STATES[state] ?? { icon: 'info', text: state.toLowerCase().replaceAll('_', ' ') || 'state unknown' };
