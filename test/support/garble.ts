import type { Garble } from './fake-nifi.js';

type Path = ReadonlyArray<string | number>;

const ODD_VALUES: readonly unknown[] = [null, undefined, {}, [], [null], '', 'text', '12', '-1', 'NaN', 0, -1, 1.5, 1e308, true, 'a\0b', '\ud800', { unexpected: true }];
const SHARE_OF_ANSWERS = 0.5;
const MAX_CHANGES = 4;

/** Replaces random parts of NiFi's answers. The same seed gives the same changes, in whatever order the requests arrive. */
export function garbleWith(seed: number): Garble {
	const asked = new Map<string, number>();
	return (body, { method, path }) => {
		const address = `${method} ${path}`;
		asked.set(address, (asked.get(address) ?? 0) + 1);
		const random = createRandom(`${seed} ${address} ${asked.get(address)}`);
		if (random() > SHARE_OF_ANSWERS) return body;
		const changes = 1 + Math.floor(random() * MAX_CHANGES);
		return Array.from({ length: changes }).reduce<unknown>(answer => changeAt(answer, pick(pathsIn(answer), random), random), structuredClone(body));
	};
}

function changeAt(value: unknown, [key, ...rest]: Path, random: () => number): unknown {
	if (key === undefined) return odd(value, random);
	if (Array.isArray(value)) return value.map((item, index) => index === key ? changeAt(item, rest, random) : item);
	const record = value as Readonly<Record<string, unknown>>;
	return { ...record, [key]: changeAt(record[key], rest, random) };
}

function odd(value: unknown, random: () => number): unknown {
	if (Array.isArray(value) && value.length > 0 && random() < 0.5) return [...value, value[0]];
	if (typeof value === 'number' && random() < 0.3) return String(value);
	return pick(ODD_VALUES, random);
}

/** Where every value in an answer is, without the answer itself. */
function pathsIn(value: unknown, before: Path = []): Path[] {
	if (typeof value !== 'object' || value === null) return [before];
	const inside = Object.entries(value).flatMap(([key, item]) => pathsIn(item, [...before, Array.isArray(value) ? Number(key) : key]));
	return before.length > 0 ? [before, ...inside] : inside.length > 0 ? inside : [before];
}

const pick = <T>(items: readonly T[], random: () => number): T => items[Math.floor(random() * items.length)] as T;

/** Mulberry32, started from a text. */
function createRandom(text: string): () => number {
	let state = [...text].reduce((hash, character) => Math.imul(hash ^ character.charCodeAt(0), 16_777_619), 2_166_136_261);
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		const mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		const result = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((result ^ (result >>> 14)) >>> 0) / 2 ** 32;
	};
}
