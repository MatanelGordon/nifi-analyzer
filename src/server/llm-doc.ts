import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_ROOT } from '../config.js';

export interface LlmDoc { read(): Promise<string>; write(content: string): Promise<void> }

/** The schema guide for AI tools. An edited copy in the data folder replaces the built-in one. */
export function createLlmDoc(dataDir: string): LlmDoc {
	const builtIn = path.join(PROJECT_ROOT, 'llm.md');
	const edited = path.join(dataDir, 'llm.md');
	return {
		async read() {
			try {
				return await readFile(edited, 'utf8');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
				return readFile(builtIn, 'utf8');
			}
		},
		write: content => writeFile(edited, content, 'utf8'),
	};
}
