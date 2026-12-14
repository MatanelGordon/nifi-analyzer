import type { ReactElement } from 'react';
import type { Link } from '../hooks/use-address.js';
import { Icon, type IconName } from '../icons.js';
import type { Access } from '../signin/SessionGate.js';

export interface NavItem {
	readonly label: string;
	readonly icon: IconName;
	readonly link: Link;
	readonly isCurrent: boolean;
	/** How many things wait for the person there. */
	readonly waiting?: number;
}

interface HeaderProps { readonly name: string; readonly home: Link; readonly items: readonly NavItem[]; readonly access: Access }

export function Header({ name, home, items, access: { session, signOut, theme, onToggleTheme } }: HeaderProps): ReactElement {
	const host = session.url.replace(/^https?:\/\//, '');
	return (
		<header className="header">
			<a className="brand" {...home}>
				<Icon name="drop" size={32} />
				<span>{name}</span>
			</a>
			<nav className="nav" aria-label="Pages">
				{items.map(({ label, icon, link, isCurrent, waiting = 0 }) => (
					<a key={label} className="nav-item" title={label} aria-current={isCurrent ? 'page' : undefined} {...link}>
						<Icon name={icon} size={18} />
						<span className="nav-label">{label}</span>
						{waiting > 0 && <span className="nav-badge" aria-label={`${waiting} waiting`}>{waiting}</span>}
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
