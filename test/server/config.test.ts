import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_VERSION, loadConfig, PROJECT_ROOT } from '../../src/config.js';
import { useResources } from '../support/cleanup.js';

const resources = useResources();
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
			nifi: { url: undefined, username: undefined, password: undefined, verifyTls: false, caFile: undefined, localhostAddress: undefined },
			llmUpdatePassword: undefined,
		});
	});

	it('come from environment variables', () => {
		const caFile = path.join(resources.tempDir(), 'ca.pem');
		writeFileSync(caFile, 'certificate');
		expect(loadConfig({
			PORT: '8088', HOST: '127.0.0.1', DATA_DIR: '/srv/data', ANALYSIS_TTL_HOURS: '1.5', MAX_PARALLEL_ANALYSES: '4',
			NIFI_URL: ' https://nifi:8443 ', NIFI_USERNAME: 'admin', NIFI_PASSWORD: ' keeps its spaces ', NIFI_VERIFY_TLS: 'Yes', NIFI_CA_FILE: caFile, LOCALHOST_ADDRESS: 'host.docker.internal',
			TRUST_PROXY: 'true', PASSWORD: 'for llm.md',
		})).toEqual({
			port: 8088, host: '127.0.0.1', dataDir: '/srv/data', analysisTtlMs: 5_400_000, maxParallelAnalyses: 4, trustProxy: true,
			nifi: { url: 'https://nifi:8443', username: 'admin', password: ' keeps its spaces ', verifyTls: true, caFile, localhostAddress: 'host.docker.internal' },
			llmUpdatePassword: 'for llm.md',
		});
	});

	it.each([
		['PORT', '70000'], ['PORT', 'http'], ['ANALYSIS_TTL_HOURS', '0'], ['ANALYSIS_TTL_HOURS', 'a day'], ['MAX_PARALLEL_ANALYSES', '0'],
		['MAX_PARALLEL_ANALYSES', '1.5'], ['NIFI_VERIFY_TLS', 'maybe'], ['TRUST_PROXY', 'ture'], ['NIFI_CA_FILE', '/no/such/file'],
	])('are refused with the name of the wrong one (%s=%s)', (name, value) => {
		expect(problem({ [name]: value })).toMatch(new RegExp(`^Invalid settings:\n  ${name}: `));
	});

	it('can all be set with Docker Compose', () => {
		const compose = readFileSync(path.join(PROJECT_ROOT, 'docker-compose.yml'), 'utf8');
		const documented = readFileSync(path.join(PROJECT_ROOT, 'README.md'), 'utf8').split('\n')
			// The image sets these itself, and the README has to say that they are for running without it.
			.filter(line => !line.includes('| Without Docker: '))
			.flatMap(line => /^\| (`[A-Z_`, ]+) \|/.exec(line)?.[1]?.replaceAll('`', '').split(', ') ?? []);
		expect(documented).toContain('TRUST_PROXY');
		expect(documented.filter(name => !compose.includes(`\${${name}:-`))).toEqual([]);
	});

	it('list all mistakes at once', () => {
		expect(problem({ PORT: 'x', TRUST_PROXY: 'x' }).split('\n')).toHaveLength(3);
	});

	// Docker Compose passes a variable that is not set as empty text.
	it.each(['NIFI_URL', 'NIFI_USERNAME', 'NIFI_VERIFY_TLS', 'NIFI_CA_FILE', 'TRUST_PROXY', 'PASSWORD'])('take an empty %s as not set', name => {
		expect(loadConfig({ [name]: '' })).toEqual(loadConfig({}));
	});

	it.each(['PORT', 'HOST', 'DATA_DIR', 'ANALYSIS_TTL_HOURS', 'MAX_PARALLEL_ANALYSES'])('take an empty %s as not set', name => {
		expect(loadConfig({ [name]: '' })).toEqual(loadConfig({}));
	});

	it('know the version of the program', () => {
		expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/);
	});
});
