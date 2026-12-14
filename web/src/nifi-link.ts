import type { SessionInfo } from './types.js';

/** The same component in NiFi's own interface. NiFi 2 moved from query parameters to a path after the #. */
export function nifiLink(session: SessionInfo, groupId: string, component?: { readonly id: string; readonly kind: string }): string {
	const base = `${session.url}/nifi`;
	const group = encodeURIComponent(groupId);
	if (session.nifi.majorVersion >= 2) {
		const path = component ? `/${LINK_KINDS[component.kind] ?? 'Processor'}/${encodeURIComponent(component.id)}` : '';
		return `${base}/#/process-groups/${group}${path}`;
	}
	return `${base}/?processGroupId=${group}&componentIds=${component ? encodeURIComponent(component.id) : ''}`;
}

const LINK_KINDS: Readonly<Record<string, string>> = {
	PROCESSOR: 'Processor', PROCESS_GROUP: 'ProcessGroup', INPUT_PORT: 'InputPort', OUTPUT_PORT: 'OutputPort',
	CONNECTION: 'Connection', FUNNEL: 'Funnel', REMOTE_GROUP: 'RemoteProcessGroup',
};
