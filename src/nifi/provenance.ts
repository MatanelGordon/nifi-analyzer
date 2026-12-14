import { sleep, type NiFiClient } from './client.js';
import { NiFiError } from './errors.js';
import { numberOr, objectsIn, textOr, textsIn } from './normalize-values.js';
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
	/** Told once per reason when NiFi answers without the events of some of its nodes. */
	readonly onIncomplete?: (reason: string) => void;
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

interface ProvenanceDto {
	readonly id?: string;
	readonly finished?: boolean;
	readonly submissionTime?: string;
	readonly results?: { readonly provenanceEvents?: readonly EventDto[]; readonly timeOffset?: number; readonly errors?: readonly string[] };
}

interface ProvenanceResponse { readonly provenance?: ProvenanceDto }

/** Part of the time line, in whole seconds. Without a start it reaches back to the first event, without an end up to now. */
interface Span { readonly start: number | undefined; readonly end: number | undefined }

type Page =
	| { readonly kind: 'events'; readonly events: readonly ProvenanceEvent[]; readonly errors: readonly string[] }
	/** More events than the page holds. NiFi does not say which ones it left out, so none were downloaded. */
	| { readonly kind: 'full'; readonly oldest: number; readonly newest: number; readonly serverTime: number | null };

const DEFAULT_PAGE_SIZE = 2000;
const MIN_PAGE_SIZE = 500;
const PAGE_GROWTH = 4;
const DEFAULT_POLL_INTERVAL_MS = 400;
const DEFAULT_POLL_TIMEOUT_MS = 180_000;
const ONE_SECOND_MS = 1000;
/** How full a page should get. The rest is room for a flow that does not run evenly. */
const TARGET_FILL = 0.6;
const MAX_WIDENING = 8;

/**
 * Yields events from newest to oldest, some at a time.
 *
 * NiFi has no cursor. When more events match than it may return, it picks the oldest
 * ones of each index, so a full page says nothing about the newest events. Therefore
 * only pages that are not full count: the time line is walked backwards in spans that
 * are made narrower when a page is full and wider when it is nearly empty. Limits have a
 * resolution of one second, so spans share their edges and events already seen are dropped.
 */
export async function* streamProvenance(client: NiFiClient, query: ProvenanceQuery, options: ProvenanceOptions = {}): AsyncGenerator<ProvenanceEvent[], void, void> {
	const basePageSize = options.pageSize ?? Math.min(DEFAULT_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, query.maxResults));
	const largestPageSize = Math.max(basePageSize, query.maxResults);
	const warn = once(options.onIncomplete);
	const seen = new Set<string>();
	// Every edge is on a whole second, or a full span of one second would be divided forever.
	const since = query.since === undefined ? undefined : startOfSecond(query.since);
	let end = query.until === undefined ? undefined : endOfSecond(query.until);
	let now = endOfSecond(Date.now());
	let pageSize = basePageSize;
	/** Null asks for everything that is left. */
	let width: number | null = null;
	/** Before this, only the question "is there anything left?" makes sense. */
	let oldestKnown: number | null = null;
	/** From here to `end` there is more than a page, also after empty spans were cut off the end. */
	let fullFrom: number | null = null;

	while (seen.size < query.maxResults) {
		const edge: number = end ?? now;
		const start: number | undefined = width === null ? since : latest(since, oldestKnown, edge - width);
		const canSplit = start === undefined || edge - start > ONE_SECOND_MS;
		const page: Page = await runQuery(client, { ...query, span: { start, end }, pageSize, mustTake: !canSplit && pageSize >= largestPageSize }, options);

		if (page.kind === 'full' && canSplit) {
			now = page.serverTime === null ? now : endOfSecond(page.serverTime);
			const limit: number = end ?? now;
			if (start === undefined) oldestKnown = Math.min(startOfSecond(page.oldest), limit - ONE_SECOND_MS);
			fullFrom = start ?? oldestKnown;
			width = narrower(start === undefined ? Infinity : limit - start, page.newest - page.oldest);
			continue;
		}
		if (page.kind === 'full') {
			pageSize = Math.min(pageSize * PAGE_GROWTH, largestPageSize);
			continue;
		}

		page.errors.forEach(warn);
		const fresh = page.events.filter(event => !seen.has(eventKey(event))).slice(0, query.maxResults - seen.size);
		for (const event of fresh) seen.add(eventKey(event));
		if (fresh.length > 0) yield fresh;
		if (start === since || start === undefined) return;

		const isPastKnown = oldestKnown !== null && start <= oldestKnown;
		width = width === null || isPastKnown ? null : wider(width, page.events.length / pageSize, fullFrom === null ? Infinity : start - fullFrom);
		if (isPastKnown) oldestKnown = null;
		pageSize = basePageSize;
		end = start;
	}
}

const startOfSecond = (time: number): number => Math.floor(time / ONE_SECOND_MS) * ONE_SECOND_MS;
const endOfSecond = (time: number): number => Math.ceil(time / ONE_SECOND_MS) * ONE_SECOND_MS;

const latest = (since: number | undefined, oldestKnown: number | null, start: number): number =>
	Math.max(since ?? -Infinity, oldestKnown ?? -Infinity, startOfSecond(start));

/** `seenMs` is the time the events of the full page cover, which tells how dense they are. */
const narrower = (width: number, seenMs: number): number => Math.max(ONE_SECOND_MS, Math.min(width / 2, seenMs * TARGET_FILL));

/** `fullMs` is how far back a span reaches that holds more than a page. Going past half of it would likely be too much again. */
function wider(width: number, fill: number, fullMs: number): number {
	const factor = fill === 0 ? MAX_WIDENING : Math.min(MAX_WIDENING, TARGET_FILL / fill);
	const limit = factor === MAX_WIDENING && fullMs > 0 ? fullMs / 2 : Infinity;
	return Math.max(ONE_SECOND_MS, Math.min(width * factor, limit));
}

function once(tell: ((reason: string) => void) | undefined): (reason: string) => void {
	const told = new Set<string>();
	return reason => {
		if (told.has(reason)) return;
		told.add(reason);
		tell?.(reason);
	};
}

export function eventKey(event: Pick<ProvenanceEvent, 'nodeId' | 'eventId'>): string {
	return `${event.nodeId ?? ''}:${event.eventId}`;
}

interface PageQuery extends ProvenanceQuery {
	readonly span: Span;
	readonly pageSize: number;
	/** Download the events even when the page is full, because it cannot be divided any further. */
	readonly mustTake: boolean;
}

async function runQuery(client: NiFiClient, query: PageQuery, options: ProvenanceOptions): Promise<Page> {
	const { signal } = options;
	// Starting a search changes nothing in NiFi, so it can be repeated like a read.
	const submitted = (await client.post<ProvenanceResponse>('/provenance', { provenance: { request: toRequest(query) } }, { signal, retry: true })).provenance;
	const id = submitted?.id;
	if (!id) throw new NiFiError('server', 'NiFi did not start the provenance query.');

	try {
		const summary = await waitUntilFinished(client, id, submitted, options);
		const full = query.mustTake ? null : asFullPage(summary, query.pageSize);
		if (full) return full;

		const { results } = (await client.get<ProvenanceResponse>(`/provenance/${id}`, { signal, query: { summarize: false, incrementalResults: false } })).provenance ?? {};
		const offset = numberOr(results?.timeOffset, 0);
		const events = objectsIn(results?.provenanceEvents).flatMap(dto => toEvent(dto, offset));
		const errors = textsIn(results?.errors);
		if (events.length === 0 && errors.length > 0) throw new NiFiError('server', errors.join(' '));
		return { kind: 'events', events: newestFirst(events), errors };
	} finally {
		// Frees the query on the server. Failing to do so is harmless: NiFi expires it.
		await client.delete(`/provenance/${id}`).catch(() => undefined);
	}
}

/** Null when the page has room left, or when its times cannot be read and it therefore cannot be divided. */
function asFullPage({ results, submissionTime }: ProvenanceDto, pageSize: number): Page | null {
	const events = objectsIn(results?.provenanceEvents);
	if (events.length < pageSize) return null;
	const offset = numberOr(results?.timeOffset, 0);
	const times = events.map(event => parseEventTime(textOr(event.eventTime, undefined), offset)).filter(time => time !== null);
	if (times.length === 0) return null;
	const [oldest, newest] = times.reduce(([min, max], time) => [Math.min(min, time), Math.max(max, time)], [Infinity, -Infinity]);
	return { kind: 'full', oldest, newest, serverTime: parseEventTime(textOr(submissionTime, undefined), offset) };
}

const newestFirst = (events: readonly ProvenanceEvent[]): readonly ProvenanceEvent[] =>
	events.toSorted((a, b) => (b.time ?? -Infinity) - (a.time ?? -Infinity) || 0);

/** Polls with summaries only, so the events are downloaded once instead of on every poll. */
async function waitUntilFinished(client: NiFiClient, id: string, submitted: ProvenanceDto, options: ProvenanceOptions): Promise<ProvenanceDto> {
	const timeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
	const deadline = Date.now() + timeoutMs;
	let latestAnswer = submitted;
	while (!latestAnswer.finished) {
		if (Date.now() >= deadline) throw new NiFiError('timeout', `The provenance query did not finish within ${Math.round(timeoutMs / 1000)} seconds.`);
		await sleep(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS, options.signal);
		const status = await client.get<ProvenanceResponse>(`/provenance/${id}`, { signal: options.signal, query: { summarize: true, incrementalResults: false } });
		latestAnswer = status.provenance ?? {};
	}
	return latestAnswer;
}

function toRequest({ span, pageSize, ...query }: PageQuery): object {
	const terms: ReadonlyArray<readonly [string, string | undefined]> = [
		['ProcessorID', query.componentId],
		['FlowFileUUID', query.flowFileUuid],
		['EventType', query.eventType],
	];
	return {
		maxResults: pageSize,
		summarize: true,
		incrementalResults: false,
		searchTerms: Object.fromEntries(terms.filter(([, value]) => value).map(([name, value]) => [name, { value }])),
		...(span.start !== undefined && { startDate: formatRequestTime(span.start) }),
		...(span.end !== undefined && { endDate: formatRequestTime(span.end) }),
	};
}

function toEvent(dto: EventDto, utcOffsetMs: number): ProvenanceEvent[] {
	const eventId = numberOr(dto.eventId, null);
	const flowFileUuid = textOr(dto.flowFileUuid, '');
	if (eventId === null || !flowFileUuid) return [];
	return [{
		eventId,
		nodeId: textOr(dto.clusterNodeId, null),
		nodeAddress: textOr(dto.clusterNodeAddress, null),
		time: parseEventTime(textOr(dto.eventTime, undefined), utcOffsetMs),
		type: textOr(dto.eventType, null),
		durationMs: nonNegative(dto.eventDuration),
		lineageMs: nonNegative(dto.lineageDuration),
		flowFileUuid,
		sizeBytes: numberOr(dto.fileSizeBytes, null),
		groupId: textOr(dto.groupId, null),
		componentId: textOr(dto.componentId, null),
		componentName: textOr(dto.componentName, null),
		contentEqual: typeof dto.contentEqual === 'boolean' ? dto.contentEqual : null,
		relationship: textOr(dto.relationship, null),
		details: textOr(dto.details, null),
		attributes: objectsIn(dto.attributes).flatMap(({ name, value }) => textOr(name, '') ? [{ name: textOr(name, ''), value: textOr(value, '') }] : []),
		parentUuids: textsIn(dto.parentUuids),
		childUuids: textsIn(dto.childUuids),
	}];
}

/** NiFi sends -1 when it does not know a duration. */
function nonNegative(value: unknown): number | null {
	const number = numberOr(value, null);
	return number === null || number < 0 ? null : number;
}
