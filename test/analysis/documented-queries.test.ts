import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { EXAMPLE_QUERIES } from '../../src/analysis/examples.js';
import { readTables } from '../../src/analysis/report.js';
import { runQuery } from '../../src/analysis/sql.js';
import { PROJECT_ROOT } from '../../src/config.js';
import type { SqlResult, TableInfo } from '../../src/shared/api.js';
import { useResources } from '../support/cleanup.js';
import { clientFor } from '../support/client.js';
import { collectInto } from '../support/collecting.js';
import { addSampleFlow, SAMPLE_NOW } from '../support/sample-flow.js';

const resources = useResources('all');
const LLM_DOC = readFileSync(path.join(PROJECT_ROOT, 'llm.md'), 'utf8');

const SECTIONS = LLM_DOC.split(/^(?=#{1,6} )/m).map(text => ({ heading: /^#{1,6} (.*)/.exec(text)?.[1] ?? 'start', text }));
const names = (text: string, name: string): boolean => new RegExp(`\\b${name}\\b`).test(text);

/** Every ```sql block, named after the heading above it. */
const documentedQueries = SECTIONS.flatMap(({ heading, text: section }) => {
	return [...section.matchAll(/^[ \t]*```sql\s*\n([\s\S]*?)^[ \t]*```/gm)].map(([, sql = ''], i) => ({ name: `${heading} (${i + 1})`, sql }));
});
/** Several statements in one block are each run on their own. */
const statements = (sql: string): string[] => sql.split(/;\s*(?:\n|$)/).filter(part => part.replace(/--.*$/gm, '').trim() !== '');

let filePath = '';
const run = (sql: string): Promise<SqlResult> => runQuery(filePath, sql);

beforeAll(async () => {
	const nifi = await resources.nifi({ nodes: ['node1', 'node2'] });
	const { generateId, tagId, slowId, auditId } = addSampleFlow(nifi);
	const flowFileUuid = 'f10f0000-0000-4000-8000-0000000000aa';
	nifi.provenance.add(
		{ eventId: 1, node: 0, time: SAMPLE_NOW, componentId: generateId, flowFileUuid, extra: { childUuids: ['c1'] } },
		{ eventId: 1, node: 1, time: SAMPLE_NOW + 50, componentId: tagId, type: 'ATTRIBUTES_MODIFIED', flowFileUuid },
		{ eventId: 2, node: 0, time: SAMPLE_NOW + 2000, componentId: slowId, type: 'SEND', flowFileUuid },
		{ eventId: 3, node: 0, time: SAMPLE_NOW + 3000, componentId: auditId, type: 'DROP', flowFileUuid, extra: { lineageDuration: 3000 } },
	);
	filePath = (await collectInto(resources.tempDir(), clientFor(nifi))).filePath;
});

describe('the example queries of the query editor', () => {
	it.each(EXAMPLE_QUERIES)('“$title” runs and finds something in a collected flow', async ({ sql }) => {
		const { columns, rows } = await run(sql);
		expect(columns.length).toBeGreaterThan(1);
		expect(rows.length).toBeGreaterThan(0);
	});

	it('are right: the slow processor is the slowest, its queue the fullest, the wait is before it', async () => {
		const first = async (title: string): Promise<unknown> => (await run(EXAMPLE_QUERIES.find(query => query.title === title)?.sql ?? '')).rows[0];
		expect(await first('Slowest processors')).toEqual(['Slow enrich', 'InvokeHTTP', 'NiFi Flow / Deliver', 1000, 2850]);
		expect(await first('Fullest queues')).toEqual(expect.arrayContaining([100]));
		expect(await first('Oldest FlowFiles at the end of the flow')).toEqual(['f10f0000-0000-4000-8000-0000000000aa', 'Audit log', 3, '2026-12-14 19:55:17']);
		expect(await first('Where a setting is used')).toEqual(['Slow enrich', 'InvokeHTTP', 'HTTP URL', 'http://enrich.example/orders']);
	});
});

describe('llm.md, the guide to the database for AI tools', () => {
	it('contains queries', () => {
		expect(documentedQueries.length).toBeGreaterThan(0);
	});

	it.each(documentedQueries)('the query under “$name” runs', async ({ sql }) => {
		for (const statement of statements(sql)) expect((await run(statement)).columns.length).toBeGreaterThan(0);
	});

	// Names such as “id” and “name” appear everywhere, so a column only counts where its own table is described.
	it('describes every table under a heading with its name, and every column there', () => {
		const tables: readonly TableInfo[] = readTables(filePath);
		const missing = tables.flatMap(table => {
			const description = SECTIONS.filter(section => names(section.heading, table.name)).map(section => section.text).join('\n');
			return description ? table.columns.filter(column => !names(description, column.name)).map(column => `${table.name}.${column.name}`) : [table.name];
		});
		expect(missing).toEqual([]);
	});
});
