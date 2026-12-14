import { useState, type ReactElement } from 'react';
import { api } from '../api.js';
import { useWorkspace } from '../app-context.js';
import { CodeToCopy } from '../components/copy.js';
import { Dialog } from '../components/dialog.js';
import { Failure, Notice } from '../components/feedback.js';
import { Tabs } from '../components/tabs.js';
import { ago, dateTime } from '../format.js';
import { useAction } from '../hooks/use-action.js';
import { useResource } from '../hooks/use-resource.js';
import { linkTo } from '../hooks/use-route.js';
import { Icon } from '../icons.js';
import { KEY_PLACEHOLDER, snippetsFor } from './snippets.js';

const CAN_READ = [
	'Find any component by name, and read its settings, state and errors',
	'See queues, throughput and the history of a processor',
	'Follow a FlowFile through the flow',
	'Run an analysis and query its results',
	'Look into the buckets of your NiFi Registry',
];
const CAN_ASK = [
	'Start, stop, enable and disable processors, ports, process groups and controller services',
	'Create process groups and ports',
	'Import a flow from a bucket',
	'Draw connections between processors, ports and process groups',
];

export function ConnectPage(): ReactElement {
	const { app } = useWorkspace();
	const info = useResource('mcp-token', signal => api.mcpToken(signal));
	const [token, setToken] = useState<string | null>(null);
	const [question, setQuestion] = useState<'replace' | 'revoke' | null>(null);
	const [client, setClient] = useState('claude-code');
	const create = useAction(async () => {
		setToken((await api.createMcpToken()).token);
		setQuestion(null);
		info.reload();
	});
	const revoke = useAction(async () => {
		await api.revokeMcpToken();
		setToken(null);
		setQuestion(null);
		info.reload();
	});
	const ask = (next: 'replace' | 'revoke'): void => {
		create.clear();
		revoke.clear();
		setQuestion(next);
	};
	const problem = info.error ?? create.error ?? revoke.error;
	const snippets = snippetsFor(location.origin, token ?? KEY_PLACEHOLDER);
	const snippet = snippets.find(candidate => candidate.key === client) ?? snippets[0];
	const isActive = info.data?.active ?? false;

	return (
		<div className="page">
			<header className="page-head">
				<h1>Connect AI</h1>
				<p className="muted">Let Claude, or any client that speaks the Model Context Protocol (MCP), read your flow and ask to change it.</p>
			</header>
			{!question && <Failure error={problem} />}

			<section className="panel">
				<header className="panel-head">
					<h2>1. Create a key</h2>
					{isActive && <span className="state good"><Icon name="check" size={14} />Active</span>}
				</header>
				<div className="panel-body stack">
					<p>The client uses this key instead of your password. It acts as you in NiFi, so it can never do more than you can.</p>
					{token && (
						<>
							<Notice tone="warning">Copy the key now. It is not shown again.</Notice>
							<CodeToCopy code={token} label="Key" />
						</>
					)}
					{isActive && !token && info.data && (
						<p className="muted">
							Created {info.data.createdAt && dateTime(info.data.createdAt)}. {info.data.lastUsedAt ? `Last used ${ago(info.data.lastUsedAt)}.` : 'Not used yet.'}
						</p>
					)}
					<div className="button-row">
						{!isActive && <button type="button" className="button primary" disabled={create.isRunning || !info.data} onClick={() => void create.run()}><Icon name="key" size={14} />Create key</button>}
						{isActive && <button type="button" className="button" onClick={() => ask('replace')}>Replace key</button>}
						{isActive && <button type="button" className="button danger" onClick={() => ask('revoke')}>Revoke</button>}
					</div>
					<p className="muted">A key stops working when you revoke it, after 7 days without use, and when NiFi Analyzer restarts.</p>
				</div>
			</section>

			<section className="panel">
				<header className="panel-head"><h2>2. Add it to your client</h2></header>
				<Tabs label="AI client" tabs={snippets.map(({ key, label }) => ({ key, label }))} selected={client} onSelect={setClient}>
					{snippet && (
						<div className="panel-body stack">
							<p>{snippet.note}{!token && <> Replace <code>{KEY_PLACEHOLDER}</code> with your key.</>}</p>
							<CodeToCopy code={snippet.code} label={`Settings for ${snippet.label}`} />
						</div>
					)}
				</Tabs>
			</section>

			<section className="panel">
				<header className="panel-head"><h2>3. Ask</h2></header>
				<div className="panel-body stack">
					<p>For example: “Why is my flow slow?”, “Stop PutFile in the Deliver group”, or “Create a process group called Archive and connect Deliver to it”.</p>
					<div className="abilities">
						<div><h3>It can read</h3><ul className="plain-list">{CAN_READ.map(text => <li key={text}>{text}</li>)}</ul></div>
						<div>
							<h3>{info.data?.readOnly ? 'Switched off here' : 'It must ask you first'}</h3>
							<ul className="plain-list">{CAN_ASK.map(text => <li key={text}>{text}</li>)}</ul>
							<p className="muted">
								{info.data?.readOnly
									? 'This server was started in read-only mode, so the client cannot ask for changes.'
									: <>You approve each change {app.approval === 'web' ? 'on the' : 'in the client, or on the'} <a {...linkTo({ page: 'changes' })}>Changes</a> page. It cannot delete anything or empty a queue.</>}
							</p>
						</div>
					</div>
				</div>
			</section>

			{question && (
				<Dialog
					title={question === 'replace' ? 'Replace the key?' : 'Revoke the key?'} onClose={() => setQuestion(null)}
					footer={<>
						<button type="button" className="button" onClick={() => setQuestion(null)}>Cancel</button>
						<button type="button" className="button danger" disabled={create.isRunning || revoke.isRunning} onClick={() => void (question === 'replace' ? create.run() : revoke.run())}>
							{question === 'replace' ? 'Replace key' : 'Revoke key'}
						</button>
					</>}
				>
					<p>Clients that use the current key are disconnected at once.</p>
					<Failure error={problem} />
				</Dialog>
			)}
		</div>
	);
}

