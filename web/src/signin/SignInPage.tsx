import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { Failure, Notice } from '../components/feedback.js';
import { useAction } from '../hooks/use-action.js';
import { isText, useStored } from '../hooks/use-stored.js';
import { Icon } from '../icons.js';
import { sessionApi } from '../request.js';
import type { SessionInfo } from '../types.js';

/** What the sign-in page has to know about the app it belongs to. */
export interface AppBasics { readonly version: string; readonly defaultUrl: string | null; readonly verifyTlsByDefault: boolean }

interface SignInPageProps {
	readonly name: string;
	readonly purpose: string;
	readonly app: AppBasics;
	readonly notice: string | null;
	readonly theme: 'light' | 'dark';
	readonly onToggleTheme: () => void;
	readonly onSignedIn: (session: SessionInfo) => void;
}

export function SignInPage({ name, purpose, app, notice, theme, onToggleTheme, onSignedIn }: SignInPageProps): ReactElement {
	const [lastUrl, setLastUrl] = useStored('url', '', isText);
	const [lastUsername, setLastUsername] = useStored('username', '', isText);
	const [url, setUrl] = useState(lastUrl || app.defaultUrl || '');
	const [username, setUsername] = useState(lastUsername);
	const [password, setPassword] = useState('');
	const [verifyTls, setVerifyTls] = useState(app.verifyTlsByDefault);
	useEffect(() => {
		document.title = `Sign in · ${name}`;
	}, [name]);

	const signIn = useAction(async () => {
		const session = await sessionApi.signIn({ url, username, password, verifyTls });
		setLastUrl(session.url);
		setLastUsername(username);
		onSignedIn(session);
	});
	const submit = (event: FormEvent): void => {
		event.preventDefault();
		void signIn.run();
	};

	return (
		<main className="sign-in">
			<button type="button" className="icon-button sign-in-theme" onClick={onToggleTheme} aria-label={theme === 'dark' ? 'Use the light theme' : 'Use the dark theme'}>
				<Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} />
			</button>
			<form className="sign-in-form" onSubmit={submit}>
				<header className="sign-in-head">
					<Icon name="drop" size={52} />
					<div>
						<h1>{name}</h1>
						<p className="muted">{purpose}</p>
					</div>
				</header>
				{notice && !signIn.error && <Notice>{notice}</Notice>}
				<Failure error={signIn.error} />
				<div className="field">
					<label htmlFor="url">NiFi address</label>
					<input
						id="url" className="input" value={url} onChange={event => setUrl(event.target.value)} required autoFocus={!url}
						placeholder="https://nifi.example.com:8443" inputMode="url" autoComplete="url" spellCheck={false}
					/>
					<span className="hint">Paste it from the browser as it is, with or without /nifi.</span>
				</div>
				<div className="field">
					<label htmlFor="username">Username</label>
					<input id="username" className="input" value={username} onChange={event => setUsername(event.target.value)} autoComplete="username" spellCheck={false} autoFocus={Boolean(url) && !username} />
				</div>
				<div className="field">
					<label htmlFor="password">Password</label>
					<input id="password" className="input" type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" autoFocus={Boolean(url && username)} />
					<span className="hint">Leave both empty if your NiFi has no login.</span>
				</div>
				<label className="checkbox">
					<input type="checkbox" checked={verifyTls} onChange={event => setVerifyTls(event.target.checked)} />
					<span>Check the server’s certificate<br /><span className="muted">{app.verifyTlsByDefault
						? 'Switch it off only if NiFi uses a certificate that it signed itself.'
						: 'Most NiFi servers inside a company sign their own, so this is off unless you need it.'}</span></span>
				</label>
				<button type="submit" className="button primary sign-in-submit" disabled={signIn.isRunning}>
					{signIn.isRunning ? <><Icon name="validating" size={14} className="spin" />Signing in</> : 'Sign in'}
				</button>
			</form>
			<p className="sign-in-foot muted">Version {app.version}. Your password is used to sign in to NiFi and is never stored on disk.</p>
		</main>
	);
}
