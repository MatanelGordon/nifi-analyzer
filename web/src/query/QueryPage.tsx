import { memo, useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { api } from '../api.js';
import { latestCompleted, useWorkspace } from '../app-context.js';
import { CopyButton } from '../components/copy.js';
import { Empty, Failure, Loading } from '../components/feedback.js';
import { count, dateTime, plural } from '../format.js';
import { useAction } from '../hooks/use-action.js';
import { useResource } from '../hooks/use-resource.js';
import { linkTo, navigate } from '../hooks/use-route.js';
import { Icon } from '../icons.js';
import type { AnalysisInfo, ExampleQuery, SqlResult, TableInfo } from '../types.js';
import { downloadCsv } from './csv.js';

export function QueryPage({ analysisId }: { readonly analysisId: string | null }): ReactElement {
	const { analyses } = useWorkspace();
	const completed = analyses.data?.filter(a => a.state === 'completed').toSorted((a, b) => b.createdAt - a.createdAt) ?? [];
	const analysis = analysisId ? completed.find(a => a.id === analysisId) : latestCompleted(analyses.data);
	// From here on the page stays with this analysis, also when a newer one finishes.
	const chosenId = analysis?.id;
	useEffect(() => {
		if (analysisId === null && chosenId) navigate({ page: 'query', analysisId: chosenId }, { replace: true });
	}, [analysisId, chosenId]);
	if (!analyses.data) return analyses.error ? <div className="centered"><Failure error={analyses.error} onRetry={analyses.reload} /></div> : <Loading />;
	if (!analysis) {
		return (
			<Empty icon="query" title={completed.length > 0 ? 'This analysis is gone' : 'Nothing to query yet'}>
				<p>Queries run on the database that an analysis makes, so they never slow NiFi down.</p>
				<a className="button primary" {...linkTo(completed.length > 0 ? { page: 'query', analysisId: null } : { page: 'analyses', analysisId: null })}>
					{completed.length > 0 ? 'Use the latest analysis' : 'Go to Analyses'}
				</a>
			</Empty>
		);
	}
	return <Workbench key={analysis.id} analysis={analysis} choices={completed} />;
}

const EDITOR_LINES = { min: 8, max: 20 };

function Workbench({ analysis, choices }: { readonly analysis: AnalysisInfo; readonly choices: readonly AnalysisInfo[] }): ReactElement {
	const help = useResource(`help:${analysis.id}`, signal => api.queryHelp(analysis.id, signal));
	const { queryDraft } = useWorkspace();
	const [sql, setSql] = useState(() => queryDraft.current);
	useEffect(() => {
		queryDraft.current = sql;
	}, [queryDraft, sql]);
	const [result, setResult] = useState<SqlResult | null>(null);
	const editor = useRef<HTMLTextAreaElement>(null);
	const query = useAction(async (text: string) => setResult(await api.query(analysis.id, text)));

	const runExample = (example: ExampleQuery): void => {
		// The text in the editor has to be the one whose result appears below it.
		if (query.isRunning) return;
		setSql(example.sql);
		void query.run(example.sql);
	};
	const insert = (text: string): void => {
		const area = editor.current;
		const [start, end] = [area?.selectionStart ?? sql.length, area?.selectionEnd ?? sql.length];
		setSql(sql.slice(0, start) + text + sql.slice(end));
		requestAnimationFrame(() => {
			area?.focus();
			area?.setSelectionRange(start + text.length, start + text.length);
		});
	};
	const onKeyDown = (event: KeyboardEvent): void => {
		if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
		event.preventDefault();
		if (sql.trim()) void query.run(sql);
	};

	return (
		<div className="split">
			<aside className="side">
				<header className="side-head"><h1>Query</h1></header>
				<div className="field">
					<label htmlFor="analysis">Analysis</label>
					<select id="analysis" className="input" value={analysis.id} onChange={event => navigate({ page: 'query', analysisId: event.target.value })}>
						{choices.map(choice => <option key={choice.id} value={choice.id}>{choice.summary?.groupName ?? 'Flow'}, {dateTime(choice.createdAt)}</option>)}
					</select>
				</div>
				<Failure error={help.error} onRetry={help.reload} />
				{help.data && (
					<>
						<h3 className="side-title">Examples</h3>
						<ul className="examples">
							{help.data.examples.map(example => (
								<li key={example.title}><button type="button" aria-disabled={query.isRunning} onClick={() => runExample(example)}><strong>{example.title}</strong><span className="muted">{example.description}</span></button></li>
							))}
						</ul>
						<h3 className="side-title">Tables</h3>
						<ul className="tables">{help.data.tables.map(table => <TableItem key={table.name} table={table} onInsert={insert} />)}</ul>
					</>
				)}
				<div className="side-foot">
					<h3>Ask an AI to write the query</h3>
					<p className="muted">Paste this description of the database into any chat, then ask your question.</p>
					<CopyButton text={api.schemaText} label="Copy the description" />
					<h3>Work on your own computer</h3>
					<p className="muted">Download the analysis and open it with <a href="/SQLiteDatabaseBrowserPortable_3.13.1.paf.exe" download>DB Browser for SQLite</a> (Windows, 26 MB).</p>
				</div>
			</aside>
			<section className="content query">
				<div className="editor">
					<label className="visually-hidden" htmlFor="sql">SQL query</label>
					<textarea id="sql" ref={editor} value={sql} onChange={event => setSql(event.target.value)} onKeyDown={onKeyDown} spellCheck={false} autoComplete="off" autoCapitalize="off" rows={Math.min(EDITOR_LINES.max, Math.max(EDITOR_LINES.min, sql.split('\n').length + 1))} />
					<div className="editor-foot">
						<button type="button" className="button primary" disabled={query.isRunning || !sql.trim()} onClick={() => void query.run(sql)}>
							<Icon name={query.isRunning ? 'validating' : 'running'} size={13} className={query.isRunning ? 'spin' : ''} />Run
						</button>
						<span className="muted">Ctrl or ⌘ with Enter. Queries can only read.</span>
						{result && !query.isRunning && (
							<span className="editor-result">
								<span className="muted">{plural(result.rows.length, 'row')}{result.truncated && ' (cut off)'} in {result.durationMs} ms</span>
								<button type="button" className="button small" disabled={result.rows.length === 0} onClick={() => downloadCsv(result, 'nifi-query.csv')}><Icon name="download" size={13} />CSV</button>
							</span>
						)}
					</div>
				</div>
				{query.error && <div className="content-pad"><Failure error={query.error} /></div>}
				{result && !query.error && <ResultTable result={result} />}
				{!result && !query.error && <Empty icon="query" title="Run a query or pick an example"><p>The database holds the flow, its history, messages and events of {analysis.summary?.groupName ?? 'the flow'}.</p></Empty>}
			</section>
		</div>
	);
}

function TableItem({ table, onInsert }: { readonly table: TableInfo; readonly onInsert: (text: string) => void }): ReactElement {
	return (
		<li>
			<details>
				<summary><span className="mono">{table.name}</span><span className="muted">{count(table.rows)}</span></summary>
				<ul>{table.columns.map(column => (
					<li key={column.name}><button type="button" className="mono" title="Insert into the query" onClick={() => onInsert(column.name)}>{column.name}</button><span className="muted">{column.type.toLowerCase()}</span></li>
				))}</ul>
			</details>
		</li>
	);
}

/** Up to a thousand rows, which must not be drawn again for every key typed above them. */
const ResultTable = memo(function ResultTable({ result }: { readonly result: SqlResult }): ReactElement {
	if (result.rows.length === 0) return <Empty icon="query" title="No rows"><p>The query ran, and nothing matched.</p></Empty>;
	const isNumber = result.columns.map((_, index) => result.rows.some(row => row[index] !== null) && result.rows.every(row => row[index] === null || typeof row[index] === 'number'));
	return (
		<div className="table-scroll result">
			{result.truncated && <p className="panel-note muted">Only the first {count(result.rows.length)} rows are shown. Add a condition, or count and group in the query.</p>}
			<table className="table">
				<thead><tr>{result.columns.map((name, index) => <th key={index} scope="col" className={isNumber[index] ? 'number' : undefined}>{name}</th>)}</tr></thead>
				<tbody>
					{result.rows.map((row, index) => (
						<tr key={index}>{row.map((value, column) => (
							<td key={column} className={isNumber[column] ? 'number' : undefined}>{value === null ? <span className="muted">null</span> : <span className="cell-text">{String(value)}</span>}</td>
						))}</tr>
					))}
				</tbody>
			</table>
		</div>
	);
});
