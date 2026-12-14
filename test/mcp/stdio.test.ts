import { describe, expect, it, vi } from 'vitest';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PROJECT_ROOT } from '../../src/config.js';
import type { ChangeRequest } from '../../src/shared/api.js';
import { startApp } from '../support/app.js';
import { useResources } from '../support/cleanup.js';
import { connectWith, type Person } from '../support/mcp.js';
import { startProgram } from '../support/programs.js';
import { addSampleFlow } from '../support/sample-flow.js';

/** Starting a program takes half a second, and much longer while the machine is busy. */
vi.setConfig({ testTimeout: 60_000 });

const resources = useResources();
const BRIDGE = 'src/mcp/stdio.ts';

async function setUp(settings: Readonly<Record<string, string>> = {}) {
	const nifi = await resources.nifi();
	addSampleFlow(nifi);
	const app = await startApp(resources, settings);
	const browser = app.browser();
	await browser.signIn(nifi);
	const { token } = (await browser.post('/mcp-token')).body as { token: string };
	return { nifi, app, browser, env: { NIFI_MCP_URL: `${app.url}/mcp`, NIFI_MCP_TOKEN: token } };
}

/** Starts the bridge the way an AI client does. */
function connect(env: Readonly<Record<string, string>>, person?: Person) {
	const tsx = createRequire(import.meta.url).resolve('tsx');
	return connectWith(resources, new StdioClientTransport({ command: process.execPath, args: ['--import', tsx, path.join(PROJECT_ROOT, BRIDGE)], env: { ...env }, stderr: 'pipe' }), person);
}

describe('the bridge for AI clients that start a program', () => {
	it('passes calls on and shows the questions of the server', async () => {
		const { nifi, env } = await setUp({ MCP_APPROVAL: 'auto' });
		const ai = await connect(env, () => 'accept');
		expect(ai.client.getServerVersion()?.name).toBe('nifi-analyzer');
		expect((await ai.call('nifi_overview')).text).toContain('NiFi 1.28.0');
		expect((await ai.call('nifi_create_group', { name: 'Archive' })).text).toContain('Approved and done.');
		expect(ai.questions).toEqual(['Allow this change to NiFi?\n\nCreate process group “Archive” in process group “NiFi Flow”']);
		expect([...nifi.flow.groups.values()].map(group => group.name)).toContain('Archive');
	});

	it('leaves approval to the web page for a client without questions', async () => {
		const { browser, env } = await setUp();
		const ai = await connect(env);
		const answer = ai.call('nifi_create_group', { name: 'Archive' });
		const { id } = await vi.waitFor(async () => {
			const [change] = (await browser.get('/changes')).body as readonly ChangeRequest[];
			if (!change) throw new Error('not there yet');
			return change;
		}, { interval: 10, timeout: 30_000 });
		await browser.post(`/changes/${id}`, { decision: 'reject' });
		expect((await answer).text).toContain('The user rejected this.');
	});

	it('goes on when NiFi Analyzer has lost the session, as after a restart', async () => {
		const { app, browser, env } = await setUp();
		const ai = await connect(env);
		expect((await ai.call('nifi_overview')).text).toContain('NiFi 1.28.0');
		// Twenty newer sessions push this one out.
		const open = () => fetch(`${app.url}/mcp`, {
			method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', authorization: `Bearer ${env.NIFI_MCP_TOKEN}` },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }),
		}).then(response => response.text());
		await Promise.all(Array.from({ length: 20 }, open));
		expect((await Promise.all([ai.call('nifi_overview'), ai.call('nifi_overview')])).map(answer => answer.text)).toEqual(Array(2).fill(expect.stringContaining('NiFi 1.28.0')));
		await browser.delete('/mcp-token');
		await expect(ai.call('nifi_overview')).rejects.toThrow(/no longer valid|Unauthorized/);
	});

	it('answers with an error instead of silence when the key is refused or nobody is there', async () => {
		const { env } = await setUp();
		await expect(connect({ ...env, NIFI_MCP_TOKEN: 'wrong' })).rejects.toThrow(/NiFi Analyzer: .*(no longer valid|Unauthorized)/);
		const gone = await resources.nifi();
		await gone.stop();
		await expect(connect({ ...env, NIFI_MCP_URL: `${gone.url}/mcp` })).rejects.toThrow(/NiFi Analyzer: /);
	});

	it('explains what is missing when it is started without a key', async () => {
		const program = startProgram(resources, BRIDGE);
		expect(await program.exit).toBe(1);
		expect(program.errors()).toContain('Set NIFI_MCP_TOKEN to the key from NiFi Analyzer, page Connect AI.');
		expect(program.output()).toBe('');
	});

	it('ends with the AI client that started it', async () => {
		const { env } = await setUp();
		const program = startProgram(resources, BRIDGE, { env });
		program.process.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } })}\n`);
		await expect.poll(program.output, { timeout: 30_000 }).toContain('"serverInfo"');
		// Anything else on this channel would break the protocol.
		for (const line of program.output().trim().split('\n')) expect(() => JSON.parse(line) as unknown).not.toThrow();
		program.process.stdin.end();
		expect(await program.exit).toBe(0);
	});
});
