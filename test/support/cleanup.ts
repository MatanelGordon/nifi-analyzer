import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach } from 'vitest';
import { startFakeNiFi, type FakeNiFi, type FakeNiFiOptions } from './fake-nifi.js';

export interface Resources {
	/** Runs after the test, newest first. */
	defer(close: () => unknown): void;
	tempDir(): string;
	nifi(options?: FakeNiFiOptions): Promise<FakeNiFi>;
}

/** Things a test opens and that must be gone afterwards. With `all`, they live until the end of the block. */
export function useResources(until: 'each' | 'all' = 'each'): Resources {
	const open: Array<() => unknown> = [];
	const closeAll = async (): Promise<void> => {
		for (const close of open.splice(0).reverse()) await close();
	};
	if (until === 'each') afterEach(closeAll);
	else afterAll(closeAll);

	const defer = (close: () => unknown): void => void open.push(close);
	return {
		defer,
		tempDir() {
			const directory = mkdtempSync(path.join(tmpdir(), 'nifi-analyzer-test-'));
			defer(() => rmSync(directory, { recursive: true, force: true }));
			return directory;
		},
		async nifi(options) {
			const nifi = await startFakeNiFi(options);
			defer(nifi.stop);
			return nifi;
		},
	};
}
