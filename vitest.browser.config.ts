import { defineConfig } from 'vitest/config';

/** Drives the built page in a real browser, against the fake NiFi. Run `pnpm test:browser`, which builds first. */
export default defineConfig({
	test: {
		environment: 'node',
		include: ['test/browser/**/*.test.ts'],
		silent: 'passed-only',
		testTimeout: 60_000,
		hookTimeout: 60_000,
		fileParallelism: false,
	},
});
