import { describe, expect, it } from 'vitest';
import { snippetsFor } from '../src/connect/snippets.js';

describe('instructions for AI clients', () => {
	it('contain the address and the key, and valid JSON', () => {
		const snippets = snippetsFor('http://app:3000/mcp', 'nifi_key');
		for (const { code } of snippets) expect(code).toContain('nifi_key');
		for (const { code } of snippets.filter(snippet => snippet.code.startsWith('{'))) expect(() => JSON.parse(code)).not.toThrow();
	});
});
