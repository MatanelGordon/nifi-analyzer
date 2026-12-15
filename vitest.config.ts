import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		environment: 'node',
		include: ['test/**/*.test.ts', 'web/test/**/*.test.ts'],
		exclude: [...configDefaults.exclude, 'test/e2e/**', 'test/browser/**'],
		// The request log and the messages of expected failures only matter when a test breaks.
		silent: 'passed-only',
		// An analysis runs in a thread of its own, which takes a while to start on a busy machine.
		expect: { poll: { timeout: 10_000 } },
		coverage: {
			provider: 'v8',
			include: ['src/**/*.{ts,mjs}'],
			exclude: [
				// Types or exports only, nothing to run.
				'src/index.ts',
				'src/nifi/dto.ts',
				'src/nifi/model.ts',
				'src/shared/api.ts',
				// These run as programs of their own. Tests start them as child processes
				// (test/server/programs.test.ts, test/analysis/sql.test.ts),
				// where v8 coverage of this process does not reach.
				'src/cli.ts',
				'src/server/index.ts',
				'src/analysis/sql-process.mjs',
				// The same for threads (test/analysis/thread.test.ts).
				'src/analysis/thread-entry.ts',
				'src/analysis/thread-entry.dev.mjs',
			],
			thresholds: { lines: 80, functions: 80, statements: 80, branches: 75 },
		},
	},
});
