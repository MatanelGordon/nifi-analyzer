/**
 * NiFi leaves out what it does not know or may not show. A value of another type than expected
 * counts as not known either, so that one odd field never costs the rest of a component.
 */

export function isObject(value: unknown): value is object {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const objectOr = <T extends object>(value: T | null | undefined): T | undefined => isObject(value) ? value : undefined;

export const listOr = <T>(value: readonly T[] | null | undefined): readonly T[] => Array.isArray(value) ? value : [];

/** The entries that are objects. */
export const objectsIn = <T extends object>(value: readonly T[] | null | undefined): readonly T[] => listOr(value).filter(isObject);

export const textsIn = (value: readonly string[] | null | undefined): readonly string[] => listOr(value).filter(item => typeof item === 'string');

/** Also reads numbers that were sent as text. */
export function numberOr<T>(value: unknown, fallback: T): number | T {
	const number = typeof value === 'string' && value.trim() ? Number(value) : value;
	return typeof number === 'number' && Number.isFinite(number) ? number : fallback;
}

export function textOr<T>(value: unknown, fallback: T): string | T {
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	return typeof value === 'string' ? value : fallback;
}
