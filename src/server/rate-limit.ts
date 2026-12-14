import type { RequestHandler } from 'express';
import { HttpError } from './http.js';

const MAX_TRACKED = 10_000;

/** Allows `max` requests per address in each window. In memory, which suits a single process. */
export function rateLimit(max: number, windowMs: number): RequestHandler {
	const hits = new Map<string, { readonly count: number; readonly resetAt: number }>();
	return (req, res, next) => {
		const now = Date.now();
		if (hits.size > MAX_TRACKED) for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
		const key = req.ip ?? 'unknown';
		const known = hits.get(key);
		const entry = known && known.resetAt > now ? { ...known, count: known.count + 1 } : { count: 1, resetAt: now + windowMs };
		hits.set(key, entry);
		if (entry.count > max) {
			res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000));
			throw new HttpError(429, 'Too many attempts. Wait a minute and try again.', 'busy');
		}
		next();
	};
}
