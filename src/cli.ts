import { mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import prompts from 'prompts';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { collect } from './analysis/collect.js';
import { readReport } from './analysis/report.js';
import { createStore } from './analysis/store.js';
import { DEFAULT_PROVENANCE_EVENTS, loadConfig } from './config.js';
import { createNiFiClient, type NiFiClient } from './nifi/client.js';
import { describeError } from './nifi/errors.js';
import { getGroupFlow } from './nifi/reads.js';

const argv = await yargs(hideBin(process.argv))
	.scriptName('pnpm analyze')
	.usage('$0 --nifi-url https://host:8443 --auth user:password\n\nReads a NiFi flow into a SQLite database.')
	.option('nifi-url', { alias: 'u', type: 'string', describe: 'Address of NiFi (NIFI_URL)' })
	.option('auth', { alias: 'a', type: 'string', describe: 'username:password. Safer: NIFI_USERNAME and NIFI_PASSWORD, which other users cannot see' })
	.option('pg-id', { type: 'string', describe: 'Process group to analyse, "root" for everything (PG_ID). Asks when left out' })
	.option('provenance', { alias: 'p', type: 'number', describe: `Provenance events per processor, 0 for none (PROVENANCE_MAX_RESULTS). Default ${DEFAULT_PROVENANCE_EVENTS}` })
	.option('hours', { type: 'number', describe: 'Only collect provenance from the last hours' })
	.option('out', { alias: 'o', type: 'string', describe: 'File to write (DB_PATH). Default ./data/output.db' })
	.check(({ provenance, hours }) => {
		if (provenance !== undefined && !(Number.isInteger(provenance) && provenance >= 0)) throw new Error('--provenance must be a whole number, such as 10000.');
		if (hours !== undefined && !(hours > 0)) throw new Error('--hours must be a number above 0.');
		return true;
	})
	.strict()
	.parse();

try {
	await main();
} catch (error) {
	console.error(`\nThe analysis failed: ${describeError(error)}`);
	process.exitCode = 1;
}

async function main(): Promise<void> {
	const { nifi } = loadConfig();
	const url = argv['nifi-url'] ?? nifi.url;
	if (!url) throw new Error('Say which NiFi to read: --nifi-url https://host:8443');

	const separator = argv.auth?.indexOf(':') ?? -1;
	if (argv.auth !== undefined && separator < 1) throw new Error('--auth must look like username:password.');
	const client = createNiFiClient({
		url,
		username: argv.auth?.slice(0, separator) ?? nifi.username,
		password: argv.auth?.slice(separator + 1) ?? nifi.password,
		verifyTls: nifi.verifyTls,
		caFile: nifi.caFile,
	});
	await client.login();

	const groupId = argv['pg-id'] ?? process.env.PG_ID ?? await askForGroup(client);
	const filePath = path.resolve(argv.out ?? process.env.DB_PATH ?? './data/output.db');
	mkdirSync(path.dirname(filePath), { recursive: true });

	const abort = new AbortController();
	process.once('SIGINT', () => abort.abort());
	const events = argv.provenance ?? provenanceFromEnvironment();
	// The last good result stays until the new one is complete.
	const unfinishedPath = `${filePath}.unfinished`;
	const store = createStore(unfinishedPath);
	const summary = await collect(client, store, {
		groupId, signal: abort.signal, provenance: { maxEventsPerProcessor: events, sinceHours: argv.hours },
	}, {
		onStep: (step, total) => console.log(`${step}${total === null ? '' : ` (${total} processors)`}`),
		onAdvance: () => undefined,
		onMessage: (level, text) => console.log(`  ${level === 'warning' ? 'Warning: ' : ''}${text}`),
	}).catch((error: unknown) => {
		store.abandon();
		for (const suffix of ['', '-journal']) rmSync(`${unfinishedPath}${suffix}`, { force: true });
		throw error;
	});
	store.finish();
	renameSync(unfinishedPath, filePath);

	console.log(`\n${summary.processors} processors, ${summary.connections} connections and ${summary.events} events saved to ${filePath}`);
	const { findings } = readReport(filePath);
	console.log(findings.length === 0 ? 'No problems found.' : `\n${findings.length} findings:`);
	for (const finding of findings) console.log(`  [${finding.severity}] ${finding.title}. ${finding.detail}`);
}

function provenanceFromEnvironment(): number {
	if (process.env.PROVENANCE_ENABLED?.toLowerCase() === 'false') return 0;
	const text = process.env.PROVENANCE_MAX_RESULTS?.trim();
	if (!text) return DEFAULT_PROVENANCE_EVENTS;
	const value = Number(text);
	if (!Number.isInteger(value) || value < 0) throw new Error(`PROVENANCE_MAX_RESULTS must be a whole number, not “${text}”.`);
	return value;
}

async function askForGroup(client: NiFiClient): Promise<string> {
	if (!process.stdin.isTTY) return 'root';
	const root = await getGroupFlow(client, 'root');
	const { groupId } = await prompts({
		type: 'select',
		name: 'groupId',
		message: 'What should be analysed?',
		choices: [{ title: 'Everything', value: root.id }, ...root.groups.map(group => ({ title: group.name, value: group.id, description: group.id }))],
	});
	if (typeof groupId !== 'string') throw new Error('Nothing was selected.');
	return groupId;
}
