import type { NiFiClient } from '../nifi/client.js';
import { mapLimit } from '../nifi/limiter.js';
import type { SearchHit } from '../nifi/model.js';
import { getControllerServices, getGroupFlow, searchFlow } from '../nifi/reads.js';

export type ComponentKind = 'PROCESSOR' | 'PROCESS_GROUP' | 'INPUT_PORT' | 'OUTPUT_PORT' | 'FUNNEL' | 'CONTROLLER_SERVICE';

export interface Found {
	readonly kind: ComponentKind;
	readonly id: string;
	readonly name: string;
	/** The group it is in. Null only for the root group. */
	readonly groupId: string | null;
	/** Names from the root down to the group it is in. */
	readonly groupPath: string;
}

/** The request cannot be carried out as written. The message tells the caller how to fix it. */
export class ChangeError extends Error {
	override readonly name = 'ChangeError';
}

const KIND_NAMES: Readonly<Record<ComponentKind, string>> = {
	PROCESSOR: 'processor',
	PROCESS_GROUP: 'process group',
	INPUT_PORT: 'input port',
	OUTPUT_PORT: 'output port',
	FUNNEL: 'funnel',
	CONTROLLER_SERVICE: 'controller service',
};
const MAX_CANDIDATES = 10;
const MAX_PARALLEL_READS = 6;
const MAX_LISTED_KINDS = 2;
const PATH_SEPARATOR = /\s*\/\s*/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ALL_KINDS = Object.keys(KIND_NAMES) as readonly ComponentKind[];

export function kindName(kind: ComponentKind): string {
	return KIND_NAMES[kind];
}

/** `processor “Slow enrich” in NiFi Flow / Deliver` */
export function describe(component: Found): string {
	const place = component.groupPath ? ` in ${singleLine(component.groupPath)}` : '';
	return `${kindName(component.kind)} “${singleLine(component.name)}”${place}`;
}

/**
 * Finds exactly one component from what people and models naturally write: an id, a name,
 * or a path such as `Deliver / Slow enrich`. Never guesses between several matches.
 */
export async function findComponent(client: NiFiClient, reference: string, kinds: readonly ComponentKind[] = ALL_KINDS): Promise<Found> {
	const text = reference.trim();
	if (!text) throw new ChangeError('A component name or id is missing.');
	const root = await getGroupFlow(client, 'root');
	const rootGroup: Found = { kind: 'PROCESS_GROUP', id: root.id, name: root.name, groupId: null, groupPath: '' };
	const isRoot = text.toLowerCase() === 'root' || text === root.id || same(text, root.name);
	if (isRoot && kinds.includes('PROCESS_GROUP')) return rootGroup;

	const hits = UUID.test(text)
		? (await search(client, text, kinds)).filter(hit => hit.id === text.toLowerCase())
		: await searchByName(client, text, kinds);
	const found = await mapLimit(hits, MAX_PARALLEL_READS, hit => locate(client, hit));
	const matches = UUID.test(text) ? found : found.filter(component => matchesPath(component, text));

	const [first, ...others] = matches;
	if (first && others.length === 0) return first;
	if (first) {
		throw new ChangeError(`“${text}” matches several components. Use the id of the one you mean:\n${candidates(matches)}`);
	}
	throw new ChangeError(await notFound(client, text, kinds));
}

async function searchByName(client: NiFiClient, text: string, kinds: readonly ComponentKind[]): Promise<SearchHit[]> {
	// A name may contain a slash itself, so try the whole text before reading it as a path.
	const whole = (await search(client, text, kinds)).filter(hit => same(hit.name, text));
	const parts = text.split(PATH_SEPARATOR);
	const [group = '', last = text] = parts.slice(-2);
	if (whole.length > 0 || parts.length === 1) return whole;
	// Most flows have many processors with the same name, so leave out the ones in other groups early.
	const isInGroup = (hit: SearchHit): boolean => hit.groupName === null || same(hit.groupName.split(PATH_SEPARATOR).at(-1) ?? '', group);
	return (await search(client, last, kinds)).filter(hit => same(hit.name, last) && isInGroup(hit));
}

/** NiFi searches services by name only from some versions on, so they are looked up directly. */
async function search(client: NiFiClient, text: string, kinds: readonly ComponentKind[]): Promise<SearchHit[]> {
	const hits = (await searchFlow(client, text)).filter(hit => (kinds as readonly string[]).includes(hit.kind));
	if (!kinds.includes('CONTROLLER_SERVICE') || hits.some(hit => hit.kind === 'CONTROLLER_SERVICE')) return hits;
	const services = await getControllerServices(client, 'root', { includeAncestors: true, includeDescendants: true });
	return [...hits, ...services
		.filter(service => same(service.id, text) || service.name.toLowerCase().includes(text.toLowerCase()))
		.map(service => ({ kind: 'CONTROLLER_SERVICE' as const, id: service.id, name: service.name, groupId: service.groupId, groupName: null, matches: [] }))];
}

async function locate(client: NiFiClient, hit: SearchHit): Promise<Found> {
	const groupPath = hit.groupId ? (await getGroupFlow(client, hit.groupId)).path.map(crumb => crumb.name).join(' / ') : '';
	return { kind: hit.kind as ComponentKind, id: hit.id, name: hit.name || kindName(hit.kind as ComponentKind), groupId: hit.groupId, groupPath };
}

/** `Deliver / Slow enrich` matches any path that ends like that. */
function matchesPath(component: Found, text: string): boolean {
	if (same(component.name, text)) return true;
	const wanted = text.split(PATH_SEPARATOR).map(part => part.toLowerCase());
	const actual = [...component.groupPath.split(PATH_SEPARATOR), component.name].map(part => part.toLowerCase());
	return wanted.length <= actual.length && wanted.every((part, i) => part === actual[actual.length - wanted.length + i]);
}

async function notFound(client: NiFiClient, text: string, kinds: readonly ComponentKind[]): Promise<string> {
	const wanted = kinds.length > MAX_LISTED_KINDS ? 'component' : kinds.map(kindName).join(' or ');
	const similar = UUID.test(text) ? [] : await search(client, text.split(PATH_SEPARATOR).at(-1) ?? text, kinds);
	const located = await Promise.all(similar.slice(0, MAX_CANDIDATES).map(hit => locate(client, hit)));
	const hint = located.length > 0 ? ` Did you mean one of these?\n${candidates(located)}` : '';
	return `There is no ${wanted} called “${text}” that this NiFi user can see.${hint}`;
}

function candidates(components: readonly Found[]): string {
	const lines = components.slice(0, MAX_CANDIDATES).map(component => `- ${describe(component)}, id ${component.id}`);
	return [...lines, ...(components.length > MAX_CANDIDATES ? ['- and more'] : [])].join('\n');
}

/** A name in NiFi may hold line breaks, which could imitate further lines of an approval. */
export function singleLine(text: string): string {
	return text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

function same(a: string, b: string): boolean {
	return a.trim().toLowerCase() === b.trim().toLowerCase();
}
