import { createContext, useContext, type RefObject } from 'react';
import type { Resource } from './hooks/use-resource.js';
import type { AnalysisInfo, AppInfo, ChangeRequest, SessionInfo } from './types.js';

/** What every page of a signed-in user may need. */
export interface Workspace {
	readonly app: AppInfo;
	readonly session: SessionInfo;
	readonly analyses: Resource<AnalysisInfo[]>;
	readonly changes: Resource<ChangeRequest[]>;
	/** What was typed on the Query page. It outlives the page, because it can be a lot of work. */
	readonly queryDraft: RefObject<string>;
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
