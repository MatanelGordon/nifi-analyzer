import { NiFiBaseClient } from './nifi-base.js';

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export interface ProvenanceEntity {
	provenance?: ProvenanceDTO;
}

export interface ProvenanceEventEntity {
	provenanceEvent?: ProvenanceEventDTO;
}

export interface ProvenanceOptionsEntity {
	provenanceOptions?: ProvenanceOptionsDTO;
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface ProvenanceDTO {
	id?: string;
	uri?: string;
	submissionTime?: string;
	expiration?: string;
	percentCompleted?: number;
	finished?: boolean;
	request?: ProvenanceRequestDTO;
	results?: ProvenanceResultsDTO;
}

export interface ProvenanceRequestDTO {
	/** Map of searchable field -> search value, e.g. { ProcessorID: { value: '<uuid>' } }. */
	searchTerms?: Partial<
		Record<
			'EventType' | 'FlowFileUUID' | 'Filename' | 'ProcessorID' | 'Relationship',
			ProvenanceSearchValueDTO
		>
	>;
	startDate?: string;
	endDate?: string;
	minimumFileSize?: string;
	maximumFileSize?: string;
	maxResults: number;
	/** Defaults to false per the NiFi REST docs. */
	summarize?: boolean;
	/** Defaults to true per the NiFi REST docs. */
	incrementalResults?: boolean;
}

export interface ProvenanceSearchValueDTO {
	value?: string;
	inverse?: boolean;
}

export interface ProvenanceResultsDTO {
	provenanceEvents?: ProvenanceEventDTO[];
	total?: string;
	totalCount?: number;
	generated?: string;
	oldestEvent?: string;
	timeOffset?: number;
	errors?: string[];
}

export interface ProvenanceEventDTO {
	id: string;
	eventId: number;
	eventTime?: string;
	eventDuration?: number;
	lineageDuration?: number;
	eventType?: string;
	flowFileUuid?: string;
	fileSize?: string;
	fileSizeBytes?: number;
	clusterNodeId?: string;
	clusterNodeAddress?: string;
	groupId?: string;
	componentId?: string;
	componentType?: string;
	componentName?: string;
	sourceSystemFlowFileId?: string;
	alternateIdentifierUri?: string;
	attributes?: AttributeDTO[];
	parentUuids?: string[];
	childUuids?: string[];
	transitUri?: string;
	relationship?: string;
	details?: string;
	contentEqual?: boolean;
	inputContentAvailable?: boolean;
	outputContentAvailable?: boolean;
	replayAvailable?: boolean;
	replayExplanation?: string;
	sourceConnectionIdentifier?: string;
}

export interface AttributeDTO {
	name?: string;
	value?: string;
}

export interface ProvenanceOptionsDTO {
	searchableFields?: ProvenanceSearchableFieldDTO[];
}

export interface ProvenanceSearchableFieldDTO {
	id?: string;
	field?: string;
	label?: string;
	type?: string;
}

// ---------------------------------------------------------------------------
// Streaming options / tuning
// ---------------------------------------------------------------------------

export interface StreamProvenanceOptions {
	/** Upper bound on events requested from NiFi for this processor. */
	maxResults: number;
	/** Delay between poll attempts while the async query completes (ms). */
	pollIntervalMs?: number;
	/** Safety ceiling on how long we keep polling a single query (ms). */
	pollTimeoutMs?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_POLL_TIMEOUT_MS = 120_000;

// ---------------------------------------------------------------------------
// REST calls
// ---------------------------------------------------------------------------

/** POST /provenance — submits an asynchronous provenance query. */
export async function submitProvenanceQuery(
	client: NiFiBaseClient,
	request: ProvenanceRequestDTO
): Promise<ProvenanceEntity> {
	const body: ProvenanceEntity = { provenance: { request } };
	return client.post<ProvenanceEntity>('/nifi-api/provenance', body);
}

/** GET /provenance/{id} — polls the status/results of a submitted query. */
export async function getProvenanceQuery(
	client: NiFiBaseClient,
	id: string,
	params?: { summarize?: boolean; incrementalResults?: boolean }
): Promise<ProvenanceEntity> {
	const query = toQueryString(params);
	return client.get<ProvenanceEntity>(`/nifi-api/provenance/${id}${query}`);
}

/** DELETE /provenance/{id} — releases server-side resources for a query. */
export async function deleteProvenanceQuery(
	client: NiFiBaseClient,
	id: string
): Promise<ProvenanceEntity> {
	return client.delete<ProvenanceEntity>(`/nifi-api/provenance/${id}`);
}

// ---------------------------------------------------------------------------
// High-level streaming
// ---------------------------------------------------------------------------

/**
 * Submits a provenance query scoped to a single processor and yields the newly
 * discovered events in batches until NiFi reports the query as finished.
 *
 * NiFi provenance queries are asynchronous: we submit once, then poll with a
 * small backoff (never a hot loop) until completion, de-duplicating events as
 * incremental results arrive. The server-side query is always cleaned up.
 *
 * Errors are propagated to the caller so provenance can be treated as a
 * best-effort, non-fatal step in the wider analysis.
 */
export async function* streamProvenanceEventsForProcessor(
	client: NiFiBaseClient,
	processorId: string,
	options: StreamProvenanceOptions
): AsyncGenerator<ProvenanceEventDTO[], void, void> {
	const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
	const pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;

	const request: ProvenanceRequestDTO = {
		searchTerms: { ProcessorID: { value: processorId } },
		summarize: false,
		incrementalResults: true,
		maxResults: options.maxResults,
	};

	const submitted = await submitProvenanceQuery(client, request);
	const queryId = submitted.provenance?.id;
	if (!queryId) {
		throw new Error('NiFi did not return a provenance query id');
	}

	const seen = new Set<string>();
	const deadline = Date.now() + pollTimeoutMs;

	try {
		while (true) {
			const res = await getProvenanceQuery(client, queryId, {
				summarize: false,
				incrementalResults: true,
			});
			const provenance = res.provenance;
			const events = provenance?.results?.provenanceEvents ?? [];

			const batch: ProvenanceEventDTO[] = [];
			for (const event of events) {
				if (!event.id || seen.has(event.id)) continue;
				seen.add(event.id);
				batch.push(event);
			}

			if (batch.length > 0) {
				yield batch;
			}

			if (provenance?.finished) {
				return;
			}

			if (Date.now() >= deadline) {
				throw new Error(
					`Provenance query for processor ${processorId} timed out after ${pollTimeoutMs}ms`
				);
			}

			await delay(pollIntervalMs);
		}
	} finally {
		// Best-effort cleanup; a failed delete must not mask a real error.
		await deleteProvenanceQuery(client, queryId).catch(() => {
			console.error(`⚠️  Failed to delete provenance query ${queryId}`);
		});
	}
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toQueryString(params?: Record<string, unknown>): string {
	if (!params) return '';
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined) search.append(key, String(value));
	}
	const query = search.toString();
	return query ? `?${query}` : '';
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
