import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { AnalysesPage } from './analysis/AnalysesPage.js';
import { api, messageOf, onSignedOut, RequestError } from './api.js';
import { WorkspaceContext, type Workspace } from './app-context.js';
import { FlowPage } from './canvas/FlowPage.js';
import { ChangesPage } from './changes/ChangesPage.js';
import { waitingOf } from './changes/order.js';
import { WaitingChange } from './changes/WaitingChange.js';
import { ErrorBoundary } from './components/error-boundary.js';
import { Failure, Loading } from './components/feedback.js';
import { ConnectPage } from './connect/ConnectPage.js';
import { useResource } from './hooks/use-resource.js';
import { navigate, useRoute, type Route } from './hooks/use-route.js';
import { useTheme } from './hooks/use-theme.js';
import { FIRST_QUERY } from './query/first-query.js';
import { QueryPage } from './query/QueryPage.js';
import { Header } from './shell/Header.js';
import { StatusStrip } from './shell/StatusStrip.js';
import { SignInPage } from './signin/SignInPage.js';
import type { AppInfo, SessionInfo } from './types.js';

const ANALYSES = { everyMs: 4000 };
/** Also in a hidden tab, where the number in its title is what tells a person that an AI client waits. */
const CHANGES = { everyMs: 3000, everyMsWhenHidden: 12_000 };

type Access =
	| { readonly state: 'opening' }
	| { readonly state: 'in'; readonly session: SessionInfo }
	| { readonly state: 'out'; readonly notice: string | null };

export function App(): ReactElement {
	const { theme, toggle } = useTheme();
	const app = useResource('app', () => api.app());
	const [access, setAccess] = useState<Access>({ state: 'opening' });

	useEffect(() => {
		api.session().then(session => setAccess({ state: 'in', session }), (error: unknown) => {
			const isExpected = error instanceof RequestError && error.isSignedOut;
			setAccess({ state: 'out', notice: isExpected ? null : messageOf(error) });
		});
	}, []);
	// Only news for someone who is signed in, not while opening the page or signing out.
	useEffect(() => onSignedOut(reason => setAccess(current => (current.state === 'in' ? { state: 'out', notice: reason } : current))), []);
	const signOut = useCallback(() => {
		setAccess({ state: 'opening' });
		// The next person should not land on what this one was looking at.
		navigate({ page: 'flow', groupId: 'root', selected: null }, { replace: true });
		api.signOut().then(
			() => setAccess({ state: 'out', notice: null }),
			() => setAccess({ state: 'out', notice: 'NiFi Analyzer did not answer, so this browser may still be signed in. Reload the page to check.' })
		);
	}, []);

	if (app.error && !app.data) return <main className="centered"><Failure error={app.error} onRetry={app.reload} /></main>;
	if (!app.data || access.state === 'opening') return <main className="centered"><Loading>One moment</Loading></main>;
	if (access.state === 'out') {
		return <SignInPage app={app.data} notice={access.notice} theme={theme} onToggleTheme={toggle} onSignedIn={session => setAccess({ state: 'in', session })} />;
	}
	return <SignedIn key={access.session.key} app={app.data} session={access.session} theme={theme} onToggleTheme={toggle} signOut={signOut} />;
}

interface SignedInProps {
	readonly app: AppInfo;
	readonly session: SessionInfo;
	readonly theme: 'light' | 'dark';
	readonly onToggleTheme: () => void;
	readonly signOut: () => void;
}

function SignedIn({ app, session, theme, onToggleTheme, signOut }: SignedInProps): ReactElement {
	const route = useRoute();
	const analyses = useResource('analyses', signal => api.analyses(signal), ANALYSES);
	const changes = useResource('changes', signal => api.changes(signal), CHANGES);
	const queryDraft = useRef(FIRST_QUERY);
	const workspace: Workspace = { app, session, analyses, changes, queryDraft, signOut };
	const waiting = waitingOf(changes.data);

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
