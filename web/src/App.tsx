import { useEffect, useRef, type ReactElement } from 'react';
import { AnalysesPage } from './analysis/AnalysesPage.js';
import { api } from './api.js';
import { WorkspaceContext, type Workspace } from './app-context.js';
import { FlowPage } from './canvas/FlowPage.js';
import { ErrorBoundary } from './components/error-boundary.js';
import { useResource } from './hooks/use-resource.js';
import { linkTo, useRoute, type Route } from './hooks/use-route.js';
import type { IconName } from './icons.js';
import { FIRST_QUERY } from './query/first-query.js';
import { QueryPage } from './query/QueryPage.js';
import { Header } from './shell/Header.js';
import { StatusStrip } from './shell/StatusStrip.js';
import { SessionGate, type Access } from './signin/SessionGate.js';
import type { AppInfo } from './types.js';

const NAME = 'NiFi Analyzer';
const ANALYSES = { everyMs: 4000 };

interface PageInfo { readonly page: Route['page']; readonly label: string; readonly icon: IconName; readonly start: Route }

const HOME: Route = { page: 'flow', groupId: 'root', selected: null };
const PAGES: readonly PageInfo[] = [
	{ page: 'flow', label: 'Flow', icon: 'flow', start: HOME },
	{ page: 'analyses', label: 'Analyses', icon: 'analyze', start: { page: 'analyses', analysisId: null } },
	{ page: 'query', label: 'Query', icon: 'query', start: { page: 'query', analysisId: null } },
];

export function App(): ReactElement {
	return (
		<SessionGate name={NAME} purpose="Find what slows a flow down, and why." loadApp={api.app}>
			{(app, access) => <SignedIn key={access.session.key} app={app} access={access} />}
		</SessionGate>
	);
}

function SignedIn({ app, access }: { readonly app: AppInfo; readonly access: Access }): ReactElement {
	const route = useRoute();
	const analyses = useResource('analyses', (signal, isRepeat) => api.analyses(signal, isRepeat), ANALYSES);
	const queryDraft = useRef(FIRST_QUERY);
	const workspace: Workspace = { app, session: access.session, analyses, queryDraft };
	const title = PAGES.find(({ page }) => page === route.page)?.label;

	useEffect(() => {
		document.title = `${title} · ${NAME}`;
	}, [title]);

	return (
		<WorkspaceContext value={workspace}>
			<div className="shell">
				<Header
					name={NAME} home={linkTo(HOME)} access={access}
					items={PAGES.map(({ page, label, icon, start }) => ({ label, icon, link: linkTo(start), isCurrent: page === route.page }))}
				/>
				<StatusStrip />
				<main className="shell-main">
					<ErrorBoundary key={route.page}><Page route={route} /></ErrorBoundary>
				</main>
			</div>
		</WorkspaceContext>
	);
}

function Page({ route }: { readonly route: Route }): ReactElement {
	switch (route.page) {
		case 'flow': return <FlowPage groupId={route.groupId} selected={route.selected} />;
		case 'analyses': return <AnalysesPage analysisId={route.analysisId} />;
		case 'query': return <QueryPage analysisId={route.analysisId} />;
	}
}
