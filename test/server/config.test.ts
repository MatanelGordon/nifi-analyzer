import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_VERSION, loadConfig, PROJECT_ROOT } from '../../src/config.js';
import { useResources } from '../support/cleanup.js';

const resources = useResources();
const TOKEN = 'a-test-token-of-length';
const problem = (env: NodeJS.ProcessEnv): string => {
	try {
		loadConfig(env);
	} catch (error) {
		return (error as Error).message;
	}
	return 'no problem';
};

describe('the settings', () => {
	it('have a default for everything', () => {
		expect(loadConfig({})).toEqual({
			port: 3000, host: '0.0.0.0', dataDir: path.resolve('./data'), analysisTtlMs: 24 * 3_600_000, maxParallelAnalyses: 2, trustProxy: false,
			nifi: { url: undefined, username: undefined, password: undefined, verifyTls: false, caFile: undefined },
			mcp: { token: undefined, readOnly: false, approval: 'web' }, llmUpdatePassword: undefined,
		});
	});

	it('come from environment variables', () => {
		const caFile = path.join(resources.tempDir(), 'ca.pem');
		writeFileSync(caFile, 'certificate');
		expect(loadConfig({
			PORT: '8088', HOST: '127.0.0.1', DATA_DIR: '/srv/data', ANALYSIS_TTL_HOURS: '1.5', MAX_PARALLEL_ANALYSES: '4',
			NIFI_URL: ' https://nifi:8443 ', NIFI_USERNAME: 'admin', NIFI_PASSWORD: ' keeps its spaces ', NIFI_VERIFY_TLS: 'Yes', NIFI_CA_FILE: caFile,
			MCP_TOKEN: TOKEN, MCP_READ_ONLY: '1', MCP_APPROVAL: 'auto', TRUST_PROXY: 'true', PASSWORD: 'for llm.md',
		})).toEqual({
			port: 8088, host: '127.0.0.1', dataDir: '/srv/data', analysisTtlMs: 5_400_000, maxParallelAnalyses: 4, trustProxy: true,
			nifi: { url: 'https://nifi:8443', username: 'admin', password: ' keeps its spaces ', verifyTls: true, caFile },
			mcp: { token: TOKEN, readOnly: true, approval: 'auto' }, llmUpdatePassword: 'for llm.md',
		});
	});

	it.each([
		['PORT', '70000'], ['PORT', 'http'], ['ANALYSIS_TTL_HOURS', '0'], ['ANALYSIS_TTL_HOURS', 'a day'], ['MAX_PARALLEL_ANALYSES', '0'],
		['MAX_PARALLEL_ANALYSES', '1.5'], ['NIFI_VERIFY_TLS', 'maybe'], ['MCP_READ_ONLY', 'ture'], ['MCP_APPROVAL', 'never'], ['NIFI_CA_FILE', '/no/such/file'],
	])('are refused with the name of the wrong one (%s=%s)', (name, value) => {
		expect(problem({ [name]: value })).toMatch(new RegExp(`^Invalid settings:\n  ${name}: `));
	});

	it('can all be set with Docker Compose', () => {
		const compose = readFileSync(path.join(PROJECT_ROOT, 'docker-compose.yml'), 'utf8');
		const documented = [...readFileSync(path.join(PROJECT_ROOT, 'README.md'), 'utf8').matchAll(/^\| (`[A-Z_`, ]+) \|/gm)]
			.flatMap(([, names = '']) => names.replaceAll('`', '').split(', '));
		expect(documented).toContain('MCP_READ_ONLY');
		// The image sets these three itself.
		const missing = documented.filter(name => !['PORT', 'HOST', 'DATA_DIR'].includes(name) && !compose.includes(`${name}: \${${name}:-}`));
		expect(missing).toEqual([]);
	});

	it('list all mistakes at once', () => {
		expect(problem({ PORT: 'x', MCP_APPROVAL: 'x' }).split('\n')).toHaveLength(3);
	});

	it('do not accept a key for AI clients that is short or useless', () => {
		expect(problem({ MCP_TOKEN: 'short', NIFI_URL: 'https://nifi' })).toContain('MCP_TOKEN: must have at least 16 characters');
		expect(problem({ MCP_TOKEN: TOKEN })).toContain('MCP_TOKEN: also needs NIFI_URL');
	});

	// Docker Compose passes a variable that is not set as empty text.
	it.each(['NIFI_URL', 'NIFI_USERNAME', 'NIFI_VERIFY_TLS', 'NIFI_CA_FILE', 'MCP_TOKEN', 'MCP_READ_ONLY', 'PASSWORD'])('take an empty %s as not set', name => {
		expect(loadConfig({ [name]: '' })).toEqual(loadConfig({}));
	});

	it.each(['PORT', 'HOST', 'DATA_DIR', 'ANALYSIS_TTL_HOURS', 'MAX_PARALLEL_ANALYSES', 'MCP_APPROVAL'])('take an empty %s as not set', name => {
		expect(loadConfig({ [name]: '' })).toEqual(loadConfig({}));
	});

	it('know the version of the program', () => {
		expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/);
	});
});
