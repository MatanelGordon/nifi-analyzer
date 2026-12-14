import type { ReactElement } from 'react';
import { useWorkspace } from '../app-context.js';
import { linkTo, type Route } from '../hooks/use-route.js';
import { Icon, type IconName } from '../icons.js';

interface NavItem { readonly page: Route['page']; readonly label: string; readonly icon: IconName; readonly route: Route }

const NAVIGATION: readonly NavItem[] = [
	{ page: 'flow', label: 'Flow', icon: 'flow', route: { page: 'flow', groupId: 'root', selected: null } },
	{ page: 'analyses', label: 'Analyses', icon: 'analyze', route: { page: 'analyses', analysisId: null } },
	{ page: 'query', label: 'Query', icon: 'query', route: { page: 'query', analysisId: null } },
	{ page: 'changes', label: 'Changes', icon: 'changes', route: { page: 'changes' } },
	{ page: 'connect', label: 'Connect AI', icon: 'connect', route: { page: 'connect' } },
];

interface HeaderProps {
	readonly page: Route['page'];
	readonly waiting: number;
	readonly theme: 'light' | 'dark';
	readonly onToggleTheme: () => void;
}

export function Header({ page, waiting, theme, onToggleTheme }: HeaderProps): ReactElement {
	const { session, signOut } = useWorkspace();
	const host = session.url.replace(/^https?:\/\//, '');
	return (
		<header className="header">
			<a className="brand" {...linkTo({ page: 'flow', groupId: 'root', selected: null })}>
				<Icon name="drop" size={32} />
				<span>NiFi Analyzer</span>
			</a>
			<nav className="nav" aria-label="Pages">
				{NAVIGATION.map(item => (
					<a key={item.page} className="nav-item" title={item.label} aria-current={item.page === page ? 'page' : undefined} {...linkTo(item.route)}>
						<Icon name={item.icon} size={18} />
						<span className="nav-label">{item.label}</span>
						{item.page === 'changes' && waiting > 0 && <span className="nav-badge" aria-label={`${waiting} waiting`}>{waiting}</span>}
					</a>
				))}
			</nav>
			<div className="account">
				<button type="button" className="icon-button" onClick={onToggleTheme} aria-label={theme === 'dark' ? 'Use the light theme' : 'Use the dark theme'}>
					<Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} />
				</button>
				<div className="account-name">
					<strong>{session.username || 'Anonymous'}</strong>
					<a href={`${session.url}/nifi`} target="_blank" rel="noreferrer" title={`Open NiFi ${session.nifi.version}`}>{host}<Icon name="external" size={11} /></a>
				</div>
				<button type="button" className="icon-button" onClick={signOut} aria-label="Sign out" title="Sign out"><Icon name="signOut" size={18} /></button>
			</div>
		</header>
	);
}
