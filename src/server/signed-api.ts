import { Router } from 'express';
import { z } from 'zod';
import type { SessionInfo, SignInRequest } from '../shared/api.js';
import type { ConnectionRegistry, SignedIn } from './connections.js';
import { createSessionCookie, createSessionLookup, HttpError, isForSession, parse, requireOwnHeader, type Signed } from './http.js';
import { rateLimit } from './rate-limit.js';

export interface SignedApiOptions {
	readonly connections: ConnectionRegistry;
	readonly cookieName: string;
	/** `signed` gives the connection of whoever asks, or refuses the request. */
	readonly addRoutes: (api: Router, signed: Signed) => void;
}

const SIGN_INS_PER_MINUTE = 10;
const ONE_MINUTE_MS = 60_000;

const signIn: z.ZodType<SignInRequest> = z.object({
	url: z.string().trim().min(1, 'Enter the address of your NiFi.').max(2000),
	username: z.string().max(500).default(''),
	password: z.string().max(5000).default(''),
	verifyTls: z.boolean().default(false),
});

/** An API for a page: signing in with a NiFi login, protection against forged requests, and the routes of the app. */
export function createSignedApi({ connections, cookieName, addRoutes }: SignedApiOptions): Router {
	const api = Router();
	const cookie = createSessionCookie(cookieName);
	const signed = createSessionLookup(connections, cookie);
	const toSession = ({ key, client, nifi }: SignedIn): SessionInfo => ({ key, url: client.url, username: client.username, nifi });

	api.use(requireOwnHeader);
	api.use((_req, res, next) => {
		res.setHeader('Cache-Control', 'no-store');
		next();
	});

	api.post('/session', rateLimit(SIGN_INS_PER_MINUTE, ONE_MINUTE_MS), async (req, res) => {
		const { sessionId, connection } = await connections.signIn(parse(signIn, req.body));
		connections.signOut(cookie.read(req));
		cookie.set(req, res, sessionId);
		res.status(201).json(toSession(connection));
	});
	api.get('/session', (req, res) => void res.json(toSession(signed(req))));
	api.delete('/session', (req, res) => {
		const session = connections.session(cookie.read(req));
		// An older tab signs itself out, not the newer sign-in of another tab.
		if (!session || isForSession(req, session.key)) {
			connections.signOut(cookie.read(req));
			cookie.clear(res);
		}
		res.status(204).end();
	});

	addRoutes(api, signed);

	api.use((_req, _res) => {
		throw new HttpError(404, 'There is nothing at this address.');
	});
	return api;
}
