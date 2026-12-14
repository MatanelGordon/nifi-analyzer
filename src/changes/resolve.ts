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

	const matches = UUID.test(text) ? await findById(client, text, kinds) : await findByName(client, text, root.name, kinds);
	const [first, ...others] = matches;
	if (first && others.length === 0) return first;
	if (first) {
		throw new ChangeError(`“${text}” matches several components. Use the id of the one you mean:\n${candidates(matches)}`);
	}
	throw new ChangeError(await notFound(client, text, kinds));
}

async function findById(client: NiFiClient, id: string, kinds: readonly ComponentKind[]): Promise<readonly Found[]> {
	return locateAll(client, (await search(client, id, kinds)).filter(hit => hit.id === id.toLowerCase()));
}

async function findByName(client: NiFiClient, text: string, rootName: string, kinds: readonly ComponentKind[]): Promise<readonly Found[]> {
	// A name may contain a slash itself, so try the whole text before reading it as a path.
	const whole = (await search(client, text, kinds)).filter(hit => same(hit.name, text));
	if (whole.length > 0) return locateAll(client, whole);

	for (const path of pathsIn(text, rootName)) {
		const [group = '', name = ''] = path.slice(-2);
		// Most flows have many processors with the same name, so leave out the ones in other groups early.
		const hits = (await search(client, name, kinds)).filter(hit => same(hit.name, name) && (hit.groupName === null || same(hit.groupName, group)));
		const found = (await locateAll(client, hits)).filter(component => endsLike(component, path));
		if (found.length > 0) return found;
	}
	return [];
}

/**
 * The ways to read a text as a path. “Deliver/Slow enrich” has two parts, and so has
 * “Deliver / Read in/out”, where only the slash with spaces around it separates.
 */
function pathsIn(text: string, rootName: string): ReadonlyArray<readonly string[]> {
	const readings = [text.split(/\s+\/\s+/), text.split(PATH_SEPARATOR)].filter(parts => parts.length > 1);
	return readings.flatMap(parts => (same(parts[0] ?? '', 'root') ? [parts, [rootName, ...parts.slice(1)]] : [parts]));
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

const locateAll = (client: NiFiClient, hits: readonly SearchHit[]): Promise<Found[]> => mapLimit(hits, MAX_PARALLEL_READS, hit => locate(client, hit));

/** `Deliver / Slow enrich` matches any path that ends like that. */
function endsLike(component: Found, path: readonly string[]): boolean {
	const full = ` / ${component.groupPath} / ${component.name}`.toLowerCase();
	return full.endsWith(` / ${path.join(' / ')}`.toLowerCase());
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

/** Invisible characters, among them the ones that show the text after them in another order. */
const INVISIBLE = /[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;

export const hasInvisible = (text: string): boolean => text.search(INVISIBLE) >= 0;

/** A name in NiFi may hold line breaks or invisible characters, which could disguise what an approval says. */
export function singleLine(text: string): string {
	return text.replace(INVISIBLE, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

function same(a: string, b: string): boolean {
	return a.trim().toLowerCase() === b.trim().toLowerCase();
}
