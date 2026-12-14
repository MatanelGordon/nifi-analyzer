import { defineConfig } from 'vitest/config';

/** Runs against the containers of `test/e2e/docker-compose.yml`, which have to be up already. */
export default defineConfig({
	test: {
		environment: 'node',
		include: ['test/e2e/**/*.test.ts'],
		silent: 'passed-only',
		// Starting a NiFi takes minutes, and a cluster shares one queue for changes.
		testTimeout: 180_000,
		hookTimeout: 420_000,
		fileParallelism: false,
		sequence: { concurrent: false },
	},
});
