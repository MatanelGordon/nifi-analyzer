import type { ReactElement } from 'react';
import { useWorkspace } from '../app-context.js';
import { Empty, Failure, Loading } from '../components/feedback.js';
import { linkTo } from '../hooks/use-route.js';
import { ChangeCard } from './ChangeCard.js';

export function ChangesPage(): ReactElement {
	const { changes } = useWorkspace();
	const list = changes.data?.toSorted((a, b) => b.createdAt - a.createdAt) ?? [];
	const open = list.filter(change => change.state === 'waiting' || change.state === 'running');
	const closed = list.filter(change => change.state !== 'waiting' && change.state !== 'running');
	return (
		<div className="page">
			<header className="page-head">
				<h1>Changes</h1>
				<p className="muted">An AI client can ask to change NiFi. Nothing happens until you approve it, here or in the client.</p>
			</header>
			<Failure error={changes.error} onRetry={changes.reload} />
			{!changes.data && !changes.error && <Loading />}
			{changes.data && list.length === 0 && (
				<Empty icon="changes" title="No requests yet">
					<p>Connect an AI client, then ask it to start, stop, enable or disable components, create process groups, import flows or connect them.</p>
					<a className="button primary" {...linkTo({ page: 'connect' })}>Connect an AI client</a>
				</Empty>
			)}
			{open.length > 0 && <section className="stack"><h2>Waiting for you</h2>{open.map(change => <ChangeCard key={change.id} change={change} />)}</section>}
			{closed.length > 0 && <section className="stack"><h2>Earlier</h2>{closed.map(change => <ChangeCard key={change.id} change={change} />)}</section>}
		</div>
	);
}
