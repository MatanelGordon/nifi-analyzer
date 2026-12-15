import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { Failure, Loading } from '../components/feedback.js';
import { goTo } from '../hooks/use-address.js';
import { useResource } from '../hooks/use-resource.js';
import { useTheme } from '../hooks/use-theme.js';
import { messageOf, onSignedOut, RequestError, sessionApi } from '../request.js';
import type { SessionInfo } from '../types.js';
import { SignInPage, type AppBasics } from './SignInPage.js';

/** What a signed-in page gets. */
export interface Access {
	readonly session: SessionInfo;
	readonly signOut: () => void;
	readonly theme: 'light' | 'dark';
	readonly onToggleTheme: () => void;
}

interface SessionGateProps<App> {
	readonly name: string;
	/** One sentence under the name. */
	readonly purpose: string;
	readonly loadApp: () => Promise<App>;
	/** Give what it returns `key={access.session.key}`, so that another sign-in starts with a fresh page. */
	readonly children: (app: App, access: Access) => ReactElement;
}

type Session =
	| { readonly state: 'opening' }
	| { readonly state: 'in'; readonly session: SessionInfo }
	| { readonly state: 'out'; readonly notice: string | null };

/** Shows the page to people who are signed in to NiFi, and the sign-in page to everybody else. */
export function SessionGate<App extends AppBasics>({ name, purpose, loadApp, children }: SessionGateProps<App>): ReactElement {
	const { theme, toggle } = useTheme();
	const app = useResource('app', loadApp);
	const [current, setCurrent] = useState<Session>({ state: 'opening' });

	useEffect(() => {
		sessionApi.session().then(session => setCurrent({ state: 'in', session }), (error: unknown) => {
			const isExpected = error instanceof RequestError && error.isSignedOut;
			setCurrent({ state: 'out', notice: isExpected ? null : messageOf(error) });
		});
	}, []);
	// Only news for someone who is signed in, not while opening the page or signing out.
	useEffect(() => onSignedOut(reason => setCurrent(before => (before.state === 'in' ? { state: 'out', notice: reason } : before))), []);
	const signOut = useCallback(() => {
		setCurrent({ state: 'opening' });
		// The next person should not land on what this one was looking at.
		goTo('/', { replace: true });
		sessionApi.signOut().then(
			() => setCurrent({ state: 'out', notice: null }),
			() => setCurrent({ state: 'out', notice: `${name} did not answer, so this browser may still be signed in. Reload the page to check.` })
		);
	}, [name]);

	if (app.error && !app.data) return <main className="centered"><Failure error={app.error} onRetry={app.reload} /></main>;
	if (!app.data || current.state === 'opening') return <main className="centered"><Loading>One moment</Loading></main>;
	if (current.state === 'out') {
		return (
			<SignInPage
				name={name} purpose={purpose} app={app.data} notice={current.notice} theme={theme} onToggleTheme={toggle}
				onSignedIn={session => setCurrent({ state: 'in', session })}
			/>
		);
	}
	return children(app.data, { session: current.session, signOut, theme, onToggleTheme: toggle });
}
