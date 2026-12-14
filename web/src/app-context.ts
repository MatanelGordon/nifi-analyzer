import { createContext, useContext } from 'react';
import type { Resource } from './hooks/use-resource.js';
import type { AnalysisInfo, AppInfo, ChangeRequest, SessionInfo } from './types.js';

/** What every page of a signed-in user may need. */
export interface Workspace {
	readonly app: AppInfo;
	readonly session: SessionInfo;
	readonly analyses: Resource<AnalysisInfo[]>;
	readonly changes: Resource<ChangeRequest[]>;
	readonly signOut: () => void;
}

export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
	const workspace = useContext(WorkspaceContext);
	if (!workspace) throw new Error('This part of the page only works after signing in.');
	return workspace;
}

export const latestCompleted = (analyses: readonly AnalysisInfo[] | null): AnalysisInfo | null =>
	analyses?.filter(analysis => analysis.state === 'completed').toSorted((a, b) => b.createdAt - a.createdAt)[0] ?? null;
