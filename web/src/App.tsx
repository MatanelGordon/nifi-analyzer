import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { AnalysesPage } from './analysis/AnalysesPage.js';
import { api, onSignedOut, RequestError } from './api.js';
import { WorkspaceContext, type Workspace } from './app-context.js';
import { FlowPage } from './canvas/FlowPage.js';
import { ChangesPage } from './changes/ChangesPage.js';
import { WaitingChange } from './changes/WaitingChange.js';
import { ErrorBoundary } from './components/error-boundary.js';
import { Failure, Loading } from './components/feedback.js';
import { ConnectPage } from './connect/ConnectPage.js';
import { useResource } from './hooks/use-resource.js';
import { useRoute, type Route } from './hooks/use-route.js';
import { useTheme } from './hooks/use-theme.js';
import { QueryPage } from './query/QueryPage.js';
import { Header } from './shell/Header.js';
import { StatusStrip } from './shell/StatusStrip.js';
import { SignInPage } from './signin/SignInPage.js';
import type { AppInfo, SessionInfo } from './types.js';

const ANALYSES_EVERY_MS = 4000;
const CHANGES_EVERY_MS = 3000;

export function App(): ReactElement {
	const { theme, toggle } = useTheme();
	const app = useResource('app', () => api.app());
	const [session, setSession] = useState<SessionInfo | null | undefined>(undefined);
	const [notice, setNotice] = useState<string | null>(null);

	useEffect(() => {
		api.session().then(setSession, (error: unknown) => {
			setSession(null);
			if (!(error instanceof RequestError && error.isSignedOut)) setNotice(error instanceof Error ? error.message : String(error));
		});
	}, []);
	useEffect(() => onSignedOut(() => setSession(current => {
		if (current) setNotice('Your session has ended. Sign in again to continue.');
		return null;
	})), []);

	if (app.error && !app.data) return <main className="centered"><Failure error={app.error} onRetry={app.reload} /></main>;
	if (!app.data || session === undefined) return <main className="centered"><Loading>Opening NiFi Analyzer</Loading></main>;
	if (session === null) {
		return (
			<SignInPage app={app.data} notice={notice} theme={theme} onToggleTheme={toggle} onSignedIn={next => {
				setNotice(null);
				setSession(next);
			}} />
		);
	}
	return <SignedIn app={app.data} session={session} theme={theme} onToggleTheme={toggle} onSignOut={() => setSession(null)} />;
}

interface SignedInProps {
	readonly app: AppInfo;
	readonly session: SessionInfo;
	readonly theme: 'light' | 'dark';
	readonly onToggleTheme: () => void;
	readonly onSignOut: () => void;
}

function SignedIn({ app, session, theme, onToggleTheme, onSignOut }: SignedInProps): ReactElement {
	const route = useRoute();
	const analyses = useResource('analyses', signal => api.analyses(signal), ANALYSES_EVERY_MS);
	const changes = useResource('changes', signal => api.changes(signal), CHANGES_EVERY_MS);
	const signOut = useCallback(() => {
		// Signing out has to work even when the server is gone.
		api.signOut().catch(() => undefined).finally(onSignOut);
	}, [onSignOut]);
	const workspace: Workspace = { app, session, analyses, changes, signOut };
	const waiting = changes.data?.filter(change => change.state === 'waiting') ?? [];

	useEffect(() => {
		document.title = `${waiting.length > 0 ? `(${waiting.length}) ` : ''}${PAGE_TITLES[route.page]} · NiFi Analyzer`;
	}, [route.page, waiting.length]);

	return (
		<WorkspaceContext value={workspace}>
			<div className="shell">
				<Header page={route.page} waiting={waiting.length} theme={theme} onToggleTheme={onToggleTheme} />
				<StatusStrip />
				{route.page !== 'changes' && waiting[0] && <WaitingChange change={waiting[0]} others={waiting.length - 1} />}
				<main className="shell-main">
					<ErrorBoundary key={route.page}><Page route={route} /></ErrorBoundary>
				</main>
			</div>
		</WorkspaceContext>
	);
}

const PAGE_TITLES: Readonly<Record<Route['page'], string>> = {
	flow: 'Flow', analyses: 'Analyses', query: 'Query', changes: 'Changes', connect: 'Connect AI',
};

function Page({ route }: { readonly route: Route }): ReactElement {
	switch (route.page) {
		case 'flow': return <FlowPage groupId={route.groupId} selected={route.selected} />;
		case 'analyses': return <AnalysesPage analysisId={route.analysisId} />;
		case 'query': return <QueryPage analysisId={route.analysisId} />;
		case 'changes': return <ChangesPage />;
		case 'connect': return <ConnectPage />;
	}
}
