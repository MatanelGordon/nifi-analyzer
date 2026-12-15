/** The provenance repository of the fake NiFi. */
import { at, HttpReply, json, textAt, type FakeRequest } from './fake-http.js';

export interface FakeEvent {
	/** Number on its node. Every node counts from 1, so numbers repeat in a cluster. */
	readonly eventId: number;
	readonly time: number;
	readonly componentId: string;
	readonly type?: string;
	readonly flowFileUuid?: string;
	/** Index into the nodes of the cluster. */
	readonly node?: number;
	readonly attributes?: Readonly<Record<string, string | null>>;
	/** Merged over the generated fields, to leave things out or add them. */
	readonly extra?: Readonly<Record<string, unknown>>;
}

export interface FakeNode { readonly id: string; readonly address: string; readonly apiPort: number }

export interface ProvenanceOptions {
	/** Offset of the server's zone, and the abbreviation it prints. */
	readonly utcOffsetMs: number;
	readonly zone: string;
	readonly nodes: readonly FakeNode[];
	/**
	 * Which events a query returns when more match than `maxResults`. NiFi 1.28 and 2.2, single and
	 * clustered, were all seen to pick the oldest ones, and to list those newest first.
	 */
	readonly selection: 'oldest' | 'newest' | 'any';
	/** The server's own clock, if it differs from the one of the tests. */
	readonly now: number | null;
	/** Polls that still say "not finished". */
	readonly pollsUntilFinished: number;
	/** What nodes that could not answer report next to the events of the others. */
	readonly errors: readonly string[];
}

interface Query { readonly request: unknown; readonly pollsLeft: number }

const DAY = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2}:\d{2}) GMT$/;

export function createFakeProvenance(nextId: () => string, describeComponent: (id: string) => object) {
	const queries = new Map<string, Query>();
	let events: readonly FakeEvent[] = [];
	let options: ProvenanceOptions = { utcOffsetMs: 0, zone: 'UTC', nodes: [], selection: 'oldest', now: null, pollsUntilFinished: 0, errors: [] };
	let asked: readonly unknown[] = [];

	function select(request: unknown): FakeEvent[] {
		const term = (name: string): string | undefined => textAt(request, 'searchTerms', name, 'value');
		const [component, flowFile, type] = [term('ProcessorID'), term('FlowFileUUID'), term('EventType')];
		const [start, end] = [parseLimit(textAt(request, 'startDate')), parseLimit(textAt(request, 'endDate'))];
		const max = Number(at(request, 'maxResults'));
		const oldestFirst = events
			.filter(e => (component === undefined || e.componentId === component) && (flowFile === undefined || uuidOf(e) === flowFile)
				&& (type === undefined || typeOf(e) === type) && (start === null || e.time >= start) && (end === null || e.time <= end))
			.toSorted((a, b) => a.time - b.time || a.eventId - b.eventId);
		// Several index directories, each answering with its own oldest events.
		if (options.selection === 'any') return oldestFirst.filter((_, i) => i % 3 !== 1).concat(oldestFirst.filter((_, i) => i % 3 === 1)).slice(0, max).toSorted((a, b) => b.time - a.time || b.eventId - a.eventId);
		return (options.selection === 'oldest' ? oldestFirst.slice(0, max) : oldestFirst.slice(Math.max(oldestFirst.length - max, 0))).reverse();
	}

	function toDto(event: FakeEvent, withDetails: boolean): object {
		const node = event.node === undefined ? undefined : options.nodes[event.node];
		return {
			// On a cluster the id is the node's id and the number in one text. Alone, it is just the number.
			id: `${node?.id ?? ''}${event.eventId}`,
			eventId: event.eventId,
			eventTime: formatTime(event.time + options.utcOffsetMs, options.zone),
			eventType: typeOf(event),
			flowFileUuid: uuidOf(event),
			fileSize: '1 KB',
			fileSizeBytes: 1024,
			...(node && { clusterNodeId: node.id, clusterNodeAddress: `${node.address}:${node.apiPort}` }),
			componentId: event.componentId,
			...describeComponent(event.componentId),
			...(withDetails && {
				eventDuration: 2, lineageDuration: 40, contentEqual: false, parentUuids: [], childUuids: [],
				attributes: Object.entries(event.attributes ?? { filename: uuidOf(event) }).map(([name, value]) => ({ name, value })),
			}),
			...event.extra,
		};
	}

	function answer(id: string, query: Query, withDetails: boolean, status = 200): HttpReply {
		const finished = query.pollsLeft <= 0;
		const found = finished ? select(query.request).map(event => toDto(event, withDetails)) : [];
		return json({
			provenance: {
				id, finished, percentCompleted: finished ? 100 : 50,
				request: query.request, submissionTime: formatTime((options.now ?? Date.now()) + options.utcOffsetMs, options.zone),
				results: { provenanceEvents: found, totalCount: found.length, timeOffset: options.utcOffsetMs, ...(options.errors.length > 0 && { errors: options.errors }) },
			},
		}, status);
	}

	return {
		add: (...more: readonly FakeEvent[]): void => { events = [...events, ...more]; },
		configure: (change: Partial<ProvenanceOptions>): void => { options = { ...options, ...change }; },
		/** The `request` part of every query that was submitted. */
		get asked(): readonly unknown[] { return asked; },
		/** Queries that were submitted and not deleted. Each one holds memory in a real NiFi. */
		get open(): number { return queries.size; },

		submit(request: FakeRequest): HttpReply {
			const wanted = at(request.body, 'provenance', 'request');
			const id = nextId();
			const query: Query = { request: wanted, pollsLeft: options.pollsUntilFinished };
			asked = [...asked, wanted];
			queries.set(id, query);
			return answer(id, query, false, 201);
		},
		read(id: string, request: FakeRequest): HttpReply {
			const query = queries.get(id);
			if (!query) throw new HttpReply(404, `Cannot find the results for the specified provenance requests. Results may have been purged.`);
			const next = { ...query, pollsLeft: query.pollsLeft - 1 };
			queries.set(id, next);
			return answer(id, next, request.query.summarize === 'false');
		},
		remove(id: string): HttpReply {
			queries.delete(id);
			return json({});
		},
	};
}

const typeOf = (event: FakeEvent): string => event.type ?? 'CREATE';
/** Built from node and number, so every event has its own FlowFile unless the test says otherwise. */
const uuidOf = (event: FakeEvent): string =>
	event.flowFileUuid ?? `f10f0000-0000-4000-8${(event.node ?? 0).toString(16).padStart(3, '0')}-${event.eventId.toString(16).padStart(12, '0')}`;

function parseLimit(text: string | undefined): number | null {
	if (text === undefined) return null;
	const match = DAY.exec(text);
	if (!match) throw new HttpReply(400, `Unable to parse date '${text}'.`);
	return Date.parse(`${match[3]}-${match[1]}-${match[2]}T${match[4]}Z`);
}

/** `12/14/2026 21:55:14.738 IST` */
function formatTime(local: number, zone: string): string {
	const iso = new Date(local).toISOString();
	return `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)} ${iso.slice(11, 23)} ${zone}`;
}
