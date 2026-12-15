import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROOT } from '../../src/config.js';
import { createLlmDoc } from '../../src/server/llm-doc.js';
import { useResources } from '../support/cleanup.js';
import { failureOf } from '../support/client.js';

const resources = useResources();

describe('the guide for AI tools', () => {
	it('is the built-in one until somebody saves another', async () => {
		const doc = createLlmDoc(resources.tempDir());
		const builtIn = readFileSync(path.join(PROJECT_ROOT, 'llm.md'), 'utf8');
		expect(await doc.read()).toBe(builtIn);
		await doc.write('# Ours\nשלום');
		expect(await doc.read()).toBe('# Ours\nשלום');
		expect(readFileSync(path.join(PROJECT_ROOT, 'llm.md'), 'utf8')).toBe(builtIn);
	});

	it('stays changed after a restart', async () => {
		const dataDir = resources.tempDir();
		await createLlmDoc(dataDir).write('# Ours');
		expect(await createLlmDoc(dataDir).read()).toBe('# Ours');
	});

	it('does not hide an edited copy that cannot be read behind the built-in one', async () => {
		const dataDir = resources.tempDir();
		mkdirSync(path.join(dataDir, 'llm.md'));
		expect(await failureOf(createLlmDoc(dataDir).read())).toMatchObject({ code: 'EISDIR' });
	});
});
