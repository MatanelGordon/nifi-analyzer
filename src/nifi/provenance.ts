import { sleep, type NiFiClient } from './client.js';
import { NiFiError } from './errors.js';
import { formatRequestTime, parseEventTime } from './time.js';

export interface ProvenanceEvent {
	/** Number of the event on its node. Only unique together with `nodeId`. */
	readonly eventId: number;
	readonly nodeId: string | null;
	readonly nodeAddress: string | null;
	readonly time: number | null;
	readonly type: string | null;
	readonly durationMs: number | null;
	readonly lineageMs: number | null;
	readonly flowFileUuid: string;
	readonly sizeBytes: number | null;
	readonly groupId: string | null;
	readonly componentId: string | null;
	readonly componentName: string | null;
	readonly contentEqual: boolean | null;
	readonly relationship: string | null;
	readonly details: string | null;
	readonly attributes: ReadonlyArray<{ readonly name: string; readonly value: string }>;
	readonly parentUuids: readonly string[];
	readonly childUuids: readonly string[];
}

export interface ProvenanceQuery {
	readonly componentId?: string;
	readonly flowFileUuid?: string;
	readonly eventType?: string;
	readonly since?: number;
	readonly until?: number;
	readonly maxResults: number;
}

export interface ProvenanceOptions {
	readonly signal?: AbortSignal | undefined;
	readonly pageSize?: number;
	readonly pollIntervalMs?: number;
	readonly pollTimeoutMs?: number;
}

interface EventDto {
	readonly eventId?: number;
	readonly id?: string;
	readonly eventTime?: string;
	readonly eventType?: string;
	readonly eventDuration?: number;
	readonly lineageDuration?: number;
	readonly flowFileUuid?: string;
	readonly fileSizeBytes?: number;
	readonly clusterNodeId?: string;
	readonly clusterNodeAddress?: string;
	readonly groupId?: string;
	readonly componentId?: string;
	readonly componentName?: string;
	readonly contentEqual?: boolean;
	readonly relationship?: string;
	readonly details?: string;
	readonly attributes?: ReadonlyArray<{ readonly name?: string; readonly value?: string | null }>;
	readonly parentUuids?: readonly string[];
	readonly childUuids?: readonly string[];
}

interface ProvenanceResponse {
	readonly provenance?: {
		readonly id?: string;
		readonly finished?: boolean;
		readonly results?: { readonly provenanceEvents?: readonly EventDto[]; readonly timeOffset?: number; readonly errors?: readonly string[] };
	};
}

interface Page {
	readonly events: readonly ProvenanceEvent[];
	/** NiFi returned as many as we allowed, so there may be older ones. */
	readonly isFull: boolean;
}

const DEFAULT_PAGE_SIZE = 2000;
const DEFAULT_POLL_INTERVAL_MS = 400;
const DEFAULT_POLL_TIMEOUT_MS = 180_000;
const ONE_SECOND_MS = 1000;

/**
 * Yields events from newest to oldest, one page at a time.
 *
 * NiFi has no cursor, but it returns the newest matches first. Each page therefore
 * ends where the previous one stopped. The limit has a resolution of one second, so
 * pages overlap and events already seen are dropped. A second holding more events
 * than a page is read again with a larger page.
 */
export async function* streamProvenance(client: NiFiClient, query: ProvenanceQuery, options: ProvenanceOptions = {}): AsyncGenerator<ProvenanceEvent[], void, void> {
	const basePageSize = Math.min(options.pageSize ?? DEFAULT_PAGE_SIZE, query.maxResults);
	const seen = new Set<string>();
	let until = query.until;
	let pageSize = basePageSize;

	while (seen.size < query.maxResults) {
		const page = await runQuery(client, { ...query, ...(until !== undefined && { until }), maxResults: pageSize }, options);
		const remaining = query.maxResults - seen.size;
		const fresh = page.events.filter(event => !seen.has(eventKey(event))).slice(0, remaining);
		for (const event of fresh) seen.add(eventKey(event));
		if (fresh.length > 0) yield fresh;
		if (!page.isFull) return;

		const oldest = page.events.reduce((min, event) => Math.min(min, event.time ?? min), Infinity);
		if (!Number.isFinite(oldest)) return;
		const next = (Math.floor(oldest / ONE_SECOND_MS) + 1) * ONE_SECOND_MS;
		const stuck = until !== undefined && next >= until;
		if (stuck && pageSize >= query.maxResults) return;
		pageSize = stuck ? Math.min(pageSize * 4, query.maxResults) : basePageSize;
		until = stuck ? until : next;
	}
}

export function eventKey(event: Pick<ProvenanceEvent, 'nodeId' | 'eventId'>): string {
	return `${event.nodeId ?? ''}:${event.eventId}`;
}

async function runQuery(client: NiFiClient, query: ProvenanceQuery, options: ProvenanceOptions): Promise<Page> {
	const { signal } = options;
	const submitted = await client.post<ProvenanceResponse>('/provenance', { provenance: { request: toRequest(query) } }, { signal });
	const id = submitted.provenance?.id;
	if (!id) throw new NiFiError('server', 'NiFi did not start the provenance query.');

	try {
		await waitUntilFinished(client, id, submitted.provenance?.finished ?? false, options);
		const full = await client.get<ProvenanceResponse>(`/provenance/${id}`, { signal, query: { summarize: false, incrementalResults: false } });
		const results = full.provenance?.results;
		const events = results?.provenanceEvents ?? [];
		if (events.length === 0 && results?.errors?.length) throw new NiFiError('server', results.errors.join(' '));
		return {
			events: events.flatMap(dto => toEvent(dto, results?.timeOffset ?? 0)),
			isFull: events.length >= query.maxResults,
		};
	} finally {
		// Frees the query on the server. Failing to do so is harmless: NiFi expires it.
		await client.delete(`/provenance/${id}`).catch(() => undefined);
	}
}

/** Polls with summaries only, so the events are downloaded once instead of on every poll. */
async function waitUntilFinished(client: NiFiClient, id: string, alreadyFinished: boolean, options: ProvenanceOptions): Promise<void> {
	const timeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
	const deadline = Date.now() + timeoutMs;
	let finished = alreadyFinished;
	while (!finished) {
		if (Date.now() >= deadline) throw new NiFiError('timeout', `The provenance query did not finish within ${Math.round(timeoutMs / 1000)} seconds.`);
		await sleep(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS, options.signal);
		const status = await client.get<ProvenanceResponse>(`/provenance/${id}`, { signal: options.signal, query: { summarize: true, incrementalResults: false } });
		finished = status.provenance?.finished ?? false;
	}
}

function toRequest(query: ProvenanceQuery): object {
	const terms: ReadonlyArray<readonly [string, string | undefined]> = [
		['ProcessorID', query.componentId],
		['FlowFileUUID', query.flowFileUuid],
		['EventType', query.eventType],
	];
	return {
		maxResults: query.maxResults,
		summarize: true,
		incrementalResults: false,
		searchTerms: Object.fromEntries(terms.filter(([, value]) => value).map(([name, value]) => [name, { value }])),
		...(query.since !== undefined && { startDate: formatRequestTime(query.since) }),
		...(query.until !== undefined && { endDate: formatRequestTime(query.until) }),
	};
}

function toEvent(dto: EventDto, utcOffsetMs: number): ProvenanceEvent[] {
	if (dto.eventId === undefined || !dto.flowFileUuid) return [];
	return [{
		eventId: dto.eventId,
		nodeId: dto.clusterNodeId ?? null,
		nodeAddress: dto.clusterNodeAddress ?? null,
		time: parseEventTime(dto.eventTime, utcOffsetMs),
		type: dto.eventType ?? null,
		// NiFi sends -1 when it does not know the duration.
		durationMs: nonNegative(dto.eventDuration),
		lineageMs: nonNegative(dto.lineageDuration),
		flowFileUuid: dto.flowFileUuid,
		sizeBytes: dto.fileSizeBytes ?? null,
		groupId: dto.groupId ?? null,
		componentId: dto.componentId ?? null,
		componentName: dto.componentName ?? null,
		contentEqual: dto.contentEqual ?? null,
		relationship: dto.relationship ?? null,
		details: dto.details ?? null,
		attributes: (dto.attributes ?? []).flatMap(a => a.name ? [{ name: a.name, value: a.value ?? '' }] : []),
		parentUuids: dto.parentUuids ?? [],
		childUuids: dto.childUuids ?? [],
	}];
}

function nonNegative(value: number | undefined): number | null {
	return value === undefined || value < 0 ? null : value;
}
