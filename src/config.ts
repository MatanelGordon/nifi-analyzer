export interface ProvenanceConfig {
	/** When false, provenance events are neither queried nor persisted. */
	enabled: boolean;
	/** Upper bound on provenance events requested per processor. */
	maxResults: number;
}

export interface Config {
	nifiUrl: string;
	nifiUsername: string;
	nifiPassword: string;
	pgId: string | null;
	dbPath: string;
	noExit: boolean;
	provenance: ProvenanceConfig;
}

const DEFAULT_PROVENANCE_MAX_RESULTS = 100_000;

export async function getConfig(conf: Partial<Config> = {}): Promise<Config> {
	const nifiUrl = conf.nifiUrl ?? process.env.NIFI_URL ?? 'https://localhost:8080';
	const nifiUsername = conf.nifiUsername ?? process.env.NIFI_USERNAME ?? 'admin';
	const nifiPassword = conf.nifiPassword ?? process.env.NIFI_PASSWORD ?? '12345678Admin!';
	const pgId = conf.pgId ?? process.env.PG_ID ?? null;
	const dbPath = conf.dbPath ?? process.env.DB_PATH ?? './data/output.db';
	const provenance = resolveProvenanceConfig(conf.provenance);

	console.log('📋 Configuration:');
	console.log(`  NiFi URL: ${nifiUrl}`);
	console.log(`  Username: ${nifiUsername}`);
	console.log(`  Database Path: ${dbPath} (SQLite)`);
	console.log(`  Process Group ID: ${pgId || 'Not specified (will prompt)'}`);
	console.log(`  Provenance: ${provenance.enabled ? `up to ${provenance.maxResults} events/processor` : 'disabled'}`);
	console.log('\n');

	return {
		nifiUrl: removeTrailingSlash(nifiUrl),
		nifiUsername,
		nifiPassword,
		pgId,
		dbPath,
		noExit: conf.noExit ?? false,
		provenance,
	};
}

function resolveProvenanceConfig(override?: Partial<ProvenanceConfig>): ProvenanceConfig {
	const maxResults =
		override?.maxResults ??
		parsePositiveInt(process.env.PROVENANCE_MAX_RESULTS, DEFAULT_PROVENANCE_MAX_RESULTS);
	const enabled =
		override?.enabled ??
		(process.env.PROVENANCE_ENABLED?.toLowerCase() ?? 'true') === 'true';

	// A non-positive budget is treated as "disabled" so callers can turn the
	// feature off simply by asking for zero events.
	return {
		enabled: enabled && maxResults > 0,
		maxResults,
	};
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
	const parsed = Number.parseInt(raw ?? '', 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function removeTrailingSlash(url: string): string {
	return url.endsWith('/') ? url.slice(0, -1) : url;
}
