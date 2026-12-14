import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** Found by looking upwards, because the depth differs between `src/` and `dist/app/`. */
export const PROJECT_ROOT = findProjectRoot(path.dirname(fileURLToPath(import.meta.url)));
export const APP_VERSION: string = JSON.parse(readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')).version;

export const DEFAULT_PROVENANCE_EVENTS = 10_000;
export const MAX_PROVENANCE_EVENTS = 1_000_000;

const flag = z.string().trim().toLowerCase().transform((value, context) => {
	if (['true', '1', 'yes', 'on'].includes(value)) return true;
	if (['false', '0', 'no', 'off'].includes(value)) return false;
	context.addIssue({ code: 'custom', message: 'must be true or false' });
	return z.NEVER;
});
const text = z.string().trim();

const environment = z.object({
	PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
	HOST: z.string().default('0.0.0.0'),
	DATA_DIR: z.string().default('./data'),
	ANALYSIS_TTL_HOURS: z.coerce.number().positive().default(24),
	MAX_PARALLEL_ANALYSES: z.coerce.number().int().min(1).default(2),
	NIFI_URL: text.optional(),
	NIFI_USERNAME: text.optional(),
	NIFI_PASSWORD: z.string().optional(),
	NIFI_VERIFY_TLS: flag.optional(),
	NIFI_CA_FILE: text.optional(),
	MCP_TOKEN: text.optional(),
	MCP_READ_ONLY: flag.default(false),
	MCP_APPROVAL: z.enum(['web', 'auto']).default('web'),
	TRUST_PROXY: flag.default(false),
	/** Allows `POST /update-llm`. The endpoint is off without it. */
	PASSWORD: text.optional(),
});

export interface AppConfig {
	readonly port: number;
	readonly host: string;
	readonly dataDir: string;
	readonly analysisTtlMs: number;
	readonly maxParallelAnalyses: number;
	/** Whether a proxy sits in front of the app, whose X-Forwarded headers can be believed. */
	readonly trustProxy: boolean;
	readonly nifi: {
		readonly url: string | undefined;
		readonly username: string | undefined;
		readonly password: string | undefined;
		readonly verifyTls: boolean;
		readonly caFile: string | undefined;
	};
	readonly mcp: { readonly token: string | undefined; readonly readOnly: boolean; readonly approval: 'web' | 'auto' };
	readonly llmUpdatePassword: string | undefined;
}

const MIN_TOKEN_LENGTH = 16;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
	// Docker Compose passes variables that are not set as empty text.
	const given = Object.fromEntries(Object.entries(env).filter(([, value]) => value?.trim()));
	const parsed = environment.safeParse(given);
	if (!parsed.success) {
		const problems = parsed.error.issues.map(issue => `  ${issue.path.join('.')}: ${issue.message}`);
		throw new Error(`Invalid settings:\n${problems.join('\n')}`);
	}
	const values = parsed.data;
	if (values.MCP_TOKEN && values.MCP_TOKEN.length < MIN_TOKEN_LENGTH) {
		throw new Error(`Invalid settings:\n  MCP_TOKEN: must have at least ${MIN_TOKEN_LENGTH} characters`);
	}
	if (values.MCP_TOKEN && !values.NIFI_URL) {
		throw new Error('Invalid settings:\n  MCP_TOKEN: also needs NIFI_URL, NIFI_USERNAME and NIFI_PASSWORD');
	}
	if (values.NIFI_CA_FILE && !existsSync(values.NIFI_CA_FILE)) {
		throw new Error(`Invalid settings:\n  NIFI_CA_FILE: ${values.NIFI_CA_FILE} does not exist`);
	}
	return {
		port: values.PORT,
		host: values.HOST,
		dataDir: path.resolve(values.DATA_DIR),
		analysisTtlMs: values.ANALYSIS_TTL_HOURS * 3_600_000,
		maxParallelAnalyses: values.MAX_PARALLEL_ANALYSES,
		trustProxy: values.TRUST_PROXY,
		nifi: {
			url: values.NIFI_URL,
			username: values.NIFI_USERNAME,
			password: values.NIFI_PASSWORD,
			// Whoever provides a certificate file wants it to be used.
			verifyTls: values.NIFI_VERIFY_TLS ?? (values.NIFI_CA_FILE !== undefined),
			caFile: values.NIFI_CA_FILE,
		},
		mcp: { token: values.MCP_TOKEN, readOnly: values.MCP_READ_ONLY, approval: values.MCP_APPROVAL },
		llmUpdatePassword: values.PASSWORD,
	};
}

function findProjectRoot(from: string): string {
	if (existsSync(path.join(from, 'package.json'))) return from;
	const parent = path.dirname(from);
	if (parent === from) throw new Error('package.json not found');
	return findProjectRoot(parent);
}
