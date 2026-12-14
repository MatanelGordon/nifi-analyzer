import { describe, expect, it } from 'vitest';
import { readReport, readTables } from '../../src/analysis/report.js';
import { NiFiError } from '../../src/nifi/errors.js';
import { mapLimit } from '../../src/nifi/limiter.js';
import { useResources } from '../support/cleanup.js';
import { clientFor } from '../support/client.js';
import { collectInto } from '../support/collecting.js';
import { inDatabase, rows } from '../support/database.js';
import { garbleWith } from '../support/garble.js';
import { addSampleFlow, SAMPLE_NOW } from '../support/sample-flow.js';

const resources = useResources();
const ROUNDS = 150;
const AT_ONCE = 8;
/** GARBLE_SEED=17 pnpm test garbled   repeats one of them. */
const ONLY = process.env.GARBLE_SEED;
const SEEDS = ONLY ? [Number(ONLY)] : Array.from({ length: ROUNDS }, (_, i) => i + 1);

/** What is wrong with the analysis of a NiFi that garbles its answers with this seed, if anything. */
async function problemWith(seed: number): Promise<string | null> {
	const nifi = await resources.nifi({ nodes: ['node-1', 'node-2'], version: seed % 2 ? '1.28.0' : '2.2.0' });
	const { generateId, slowId } = addSampleFlow(nifi);
	nifi.provenance.add(...[generateId, slowId].flatMap((componentId, n) => Array.from({ length: 5 }, (_, i) => ({
		eventId: n * 10 + i, time: SAMPLE_NOW - i * 1000, componentId, nodeIndex: i % 2, attributes: { filename: `${i}`, size: '10' },
	}))));
	nifi.garble(garbleWith(seed));
	try {
		const { filePath } = await collectInto(resources.tempDir(), clientFor(nifi), { events: 5 });
		JSON.stringify([readReport(filePath), readTables(filePath)]);
		return damageIn(filePath);
	} catch (error) {
		// Without a version or a starting group there is nothing to analyze. After that, nothing may end it.
		const isEarly = nifi.count('GET', /status\/history/) === 0;
		return error instanceof NiFiError && isEarly ? null : `${isEarly ? 'early' : 'late'} ${error instanceof Error ? error.stack : String(error)}`;
	}
}

function damageIn(filePath: string): string | null {
	const numeric = inDatabase(filePath, db => db.prepare<[], { table: string; column: string }>(`
		SELECT t.name AS "table", c.name AS "column" FROM sqlite_schema t, pragma_table_info(t.name) c WHERE t.type = 'table' AND c.type IN ('INTEGER', 'REAL')
	`).all());
	const misfits = numeric.filter(({ table, column }) => rows(filePath, `SELECT 1 FROM "${table}" WHERE typeof("${column}") NOT IN ('integer', 'real', 'null') LIMIT 1`).length > 0);
	const broken = [...rows(filePath, 'PRAGMA foreign_key_check'), ...rows(filePath, 'PRAGMA integrity_check').filter(row => row.integrity_check !== 'ok')];
	return misfits.length + broken.length > 0 ? JSON.stringify({ misfits, broken }) : null;
}

describe('a NiFi that answers with nonsense here and there', () => {
	it('never breaks the analysis or the database', async () => {
		const problems = await mapLimit(SEEDS, AT_ONCE, async seed => ({ seed, problem: await problemWith(seed) }));
		expect(problems.filter(({ problem }) => problem !== null)).toEqual([]);
	}, 60_000);
});
