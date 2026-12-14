// Copies the files that tsc does not handle into the build.
import { cp } from 'node:fs/promises';

await cp('src/analysis/sql-process.mjs', 'dist/app/analysis/sql-process.mjs');
