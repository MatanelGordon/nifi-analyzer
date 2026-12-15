/**
 * The next answer, with every part that did not change taken from the previous one. A large flow
 * is asked for every few seconds, and this way only the cards with new numbers are drawn again.
 * For plain JSON values.
 */
export function reuse<T>(previous: unknown, next: T): T {
	if (Object.is(previous, next) || !isObject(previous) || !isObject(next) || Array.isArray(previous) !== Array.isArray(next)) return next;
	const keys = Object.keys(next);
	const before = previous as Readonly<Record<string, unknown>>;
	const after = next as Readonly<Record<string, unknown>>;
	const merged = keys.map(key => [key, reuse(before[key], after[key])] as const);
	const isSame = keys.length === Object.keys(previous).length && merged.every(([key, value]) => key in before && Object.is(value, before[key]));
	if (isSame) return previous as T;
	return (Array.isArray(next) ? merged.map(([, value]) => value) : Object.fromEntries(merged)) as T;
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;
