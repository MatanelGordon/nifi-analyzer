import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { useResources } from '../support/cleanup.js';
import { LOGIN } from '../support/client.js';
import { rows } from '../support/database.js';
import { startProgram } from '../support/programs.js';
import { addSampleFlow } from '../support/sample-flow.js';

/** Starting a program takes half a second, and much longer while the machine is busy. */
vi.setConfig({ testTimeout: 60_000 });

const resources = useResources();
const SERVER = 'src/server/index.ts';
const CLI = 'src/cli.ts';

const LOWEST_PORT = 20_000;
const PORTS = 20_000;

/** A free port below those the system hands out, so that no other test takes it in the meantime. */
async function freePort(): Promise<number> {
	const port = LOWEST_PORT + Math.floor(Math.random() * PORTS);
	const probe = createServer();
	const isFree = await new Promise<boolean>(resolve => {
		probe.once('error', () => resolve(false));
		probe.listen(port, '127.0.0.1', () => resolve(true));
	});
	if (!isFree) return freePort();
	await new Promise(resolve => probe.close(resolve));
	return port;
}

describe('the server program', () => {
	it('starts, answers, and stops when asked to', async () => {
		const port = await freePort();
		const server = startProgram(resources, SERVER, { env: { PORT: String(port), HOST: '127.0.0.1', DATA_DIR: resources.tempDir(), MCP_READ_ONLY: 'true' } });
		await expect.poll(server.output, { timeout: 30_000 }).toContain(`is ready on http://localhost:${port}`);
		expect(server.output()).toContain(`http://localhost:${port}/mcp (read-only)`);
		expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
		server.process.kill('SIGTERM');
		expect(await server.exit).toBe(0);
	});

	it('explains wrong settings and a port that is taken, instead of showing a stack trace', async () => {
		const wrong = startProgram(resources, SERVER, { env: { PORT: 'abc' } });
		expect(await wrong.exit).toBe(1);
		expect(wrong.errors()).toMatch(/^Invalid settings:\n {2}PORT: /);
		expect(wrong.errors()).not.toContain('    at ');

		const { port } = new URL((await resources.nifi()).url);
		const taken = startProgram(resources, SERVER, { env: { PORT: port, HOST: '127.0.0.1', DATA_DIR: resources.tempDir() } });
		expect(await taken.exit).toBe(1);
		expect(taken.errors()).toContain(`Could not listen on port ${port}`);
	});
});

describe('the command line program', () => {
	it('writes the analysis to a file and prints what it found', async () => {
		const nifi = await resources.nifi({ login: LOGIN });
		const { deliverId } = addSampleFlow(nifi);
		const out = path.join(resources.tempDir(), 'new', 'flow.db');
		const run = startProgram(resources, CLI, { args: ['--nifi-url', nifi.url, '--auth', `${LOGIN.username}:${LOGIN.password}`, '--pg-id', deliverId, '--provenance', '0', '--out', out] });
		expect(await run.exit).toBe(0);
		expect(run.output()).toContain(`2 processors, 2 connections and 0 events saved to ${out}`);
		expect(run.output()).toMatch(/\[(critical|warning)\] .*Slow enrich/);
		expect(rows(out, 'SELECT count(*) AS n FROM processors_info')).toEqual([{ n: 2 }]);
	});

	it('takes its settings from the environment and everything when nobody can be asked', async () => {
		const nifi = await resources.nifi({ login: { ...LOGIN, password: 'with:colon' } });
		addSampleFlow(nifi);
		const out = path.join(resources.tempDir(), 'flow.db');
		const run = startProgram(resources, CLI, { env: { NIFI_URL: nifi.url, NIFI_USERNAME: 'admin', NIFI_PASSWORD: 'with:colon', DB_PATH: out, PROVENANCE_ENABLED: 'false' } });
		expect(await run.exit).toBe(0);
		expect(run.output()).toContain('7 processors');
		expect(nifi.count('POST', /^\/provenance$/)).toBe(0);
	});

	it('fails with one clear sentence and an exit code', async () => {
		const nifi = await resources.nifi({ login: LOGIN });
		const out = path.join(resources.tempDir(), 'flow.db');
		const [noAddress, wrongPassword, oddAuth] = [
			startProgram(resources, CLI, { args: ['--out', out] }),
			startProgram(resources, CLI, { args: ['-u', nifi.url, '-a', 'admin:wrong', '-o', out] }),
			startProgram(resources, CLI, { args: ['-u', nifi.url, '-a', 'admin', '-o', out] }),
		];
		expect(await Promise.all([noAddress.exit, wrongPassword.exit, oddAuth.exit])).toEqual([1, 1, 1]);
		expect(noAddress.errors()).toContain('Say which NiFi to read: --nifi-url https://host:8443');
		expect(wrongPassword.errors()).toContain('NiFi did not accept this username and password.');
		expect(oddAuth.errors()).toContain('--auth must look like username:password.');
		expect(existsSync(out)).toBe(false);
	});

	it('keeps the last good result when a new run fails', async () => {
		const nifi = await resources.nifi();
		nifi.fail({ path: /process-groups/, status: 403, body: 'No.' });
		const out = path.join(resources.tempDir(), 'flow.db');
		writeFileSync(out, 'the last good result');
		const run = startProgram(resources, CLI, { args: ['-u', nifi.url, '--pg-id', 'root', '-o', out] });
		expect(await run.exit).toBe(1);
		expect(readFileSync(out, 'utf8')).toBe('the last good result');
	});

	it('refuses a number of events that is none', async () => {
		const nifi = await resources.nifi();
		addSampleFlow(nifi);
		const run = startProgram(resources, CLI, { args: ['-u', nifi.url, '--provenance', '10k', '-o', path.join(resources.tempDir(), 'flow.db')] });
		expect(await run.exit).toBe(1);
	});
});
