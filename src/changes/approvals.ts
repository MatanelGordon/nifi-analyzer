import { randomUUID } from 'node:crypto';
import type { NiFiClient } from '../nifi/client.js';
import { describeError } from '../nifi/errors.js';
import type { ChangeRequest, ChangeStepInfo } from '../shared/api.js';
import { planSteps, type PlannedStep } from './plan.js';
import { singleLine, type Found } from './resolve.js';
import type { Step } from './steps.js';

export interface ChangeInput {
	readonly steps: readonly Step[];
	readonly reason: string | null;
	readonly requestedBy: string;
}

export type Decision = 'approve' | 'reject';

export interface ApprovalStore {
	/** Plans the change and leaves it waiting for a person. Throws when it cannot work. */
	request(owner: string, client: NiFiClient, input: ChangeInput): Promise<ChangeRequest>;
	/** Returns false when there is nothing to decide: unknown, not yours, or already decided. */
	decide(owner: string, id: string, decision: Decision, via: 'web' | 'client'): boolean;
	get(owner: string, id: string): ChangeRequest | null;
	/** Newest first. */
	list(owner: string): ChangeRequest[];
	/** Resolves when the change has ended, or after `timeoutMs` with whatever state it is in. */
	waitUntilFinished(owner: string, id: string, timeoutMs: number): Promise<ChangeRequest | null>;
	close(): void;
}

export interface ApprovalOptions {
	readonly expiresAfterMs?: number;
	readonly onAudit?: (entry: Readonly<Record<string, unknown>>) => void;
}

interface Entry {
	readonly owner: string;
	readonly request: ChangeRequest;
	readonly planned: readonly PlannedStep[];
}

const DEFAULT_EXPIRY_MS = 15 * 60_000;
const MAX_KEPT_PER_OWNER = 100;
const MAX_WAITING_PER_OWNER = 20;

/**
 * Holds change requests until a person decides. This is the only place that runs them, and
 * only after `decide(…, 'approve')`. See ADR-0001.
 */
export function createApprovalStore(options: ApprovalOptions = {}): ApprovalStore {
	const expiresAfterMs = options.expiresAfterMs ?? DEFAULT_EXPIRY_MS;
	const entries = new Map<string, Entry>();
	const timers = new Map<string, NodeJS.Timeout>();
	const listeners = new Map<string, Set<() => void>>();
	/** Changes of one user run one after the other, in the order they were approved. */
	const lanes = new Map<string, Promise<void>>();

	const owned = (owner: string, id: string): Entry | null => {
		const entry = entries.get(id);
		return entry?.owner === owner ? entry : null;
	};

	const patch = (id: string, change: Partial<ChangeRequest>): void => {
		const entry = entries.get(id);
		if (!entry) return;
		entries.set(id, { ...entry, request: { ...entry.request, ...change } });
		if (isFinished(entries.get(id)?.request)) {
			for (const notify of listeners.get(id) ?? []) notify();
			listeners.delete(id);
		}
	};

	const patchStep = (id: string, index: number, change: Partial<ChangeStepInfo>): void => {
		const steps = entries.get(id)?.request.steps ?? [];
		patch(id, { steps: steps.map((step, i) => i === index ? { ...step, ...change } : step) });
	};

	const audit = (id: string, event: string): void => {
		const entry = entries.get(id);
		if (!entry) return;
		const { request } = entry;
		options.onAudit?.({
			event, change: id, owner: entry.owner, requestedBy: request.requestedBy, decidedVia: request.decidedVia,
			steps: request.steps.map(step => ({ summary: step.summary, state: step.state, result: step.result })),
			...(request.error && { error: request.error }),
		});
	};

	async function run(id: string): Promise<void> {
		const planned = entries.get(id)?.planned ?? [];
		const created = new Map<string, Found>();
		const fail = (index: number, error: unknown, untouched: boolean): void => {
			const message = `${describeError(error)}${untouched ? ' Nothing was done. Ask for the change again to see what it would do now.' : ''}`;
			planned.forEach((_, i) => {
				if (i === index) patchStep(id, i, { state: 'failed', result: message });
				else if (i > index || untouched) patchStep(id, i, { state: 'skipped' });
			});
			patch(id, { state: 'failed', error: message, finishedAt: Date.now() });
			audit(id, 'failed');
		};

		const checks = await Promise.allSettled(planned.map(async step => step.verify?.()));
		const changed = checks.findIndex(check => check.status === 'rejected');
		if (changed >= 0) return fail(changed, (checks[changed] as PromiseRejectedResult).reason, true);

		for (const [index, step] of planned.entries()) {
			patchStep(id, index, { state: 'running' });
			try {
				const result = await step.run(created);
				if (step.label && result.created) created.set(step.label, result.created);
				patchStep(id, index, { state: 'done', result: result.text });
			} catch (error) {
				return fail(index, error, false);
			}
		}
		patch(id, { state: 'done', finishedAt: Date.now() });
		audit(id, 'done');
	}

	function expire(id: string): void {
		timers.delete(id);
		if (entries.get(id)?.request.state !== 'waiting') return;
		patch(id, { state: 'expired', finishedAt: Date.now() });
		audit(id, 'expired');
	}

	function forgetOldest(owner: string): void {
		const finished = [...entries.entries()].filter(([, entry]) => entry.owner === owner && isFinished(entry.request));
		for (const [id] of finished.slice(0, Math.max(finished.length - MAX_KEPT_PER_OWNER, 0))) entries.delete(id);
	}

	return {
		async request(owner, client, input) {
			const waiting = [...entries.values()].filter(entry => entry.owner === owner && entry.request.state === 'waiting');
			if (waiting.length >= MAX_WAITING_PER_OWNER) throw new Error(`${waiting.length} changes already wait for approval. Decide on those first.`);

			const planned = await planSteps(client, input.steps);
			const now = Date.now();
			const request: ChangeRequest = {
				id: randomUUID(), state: 'waiting', reason: input.reason && singleLine(input.reason), requestedBy: singleLine(input.requestedBy),
				steps: planned.map(step => ({ summary: singleLine(step.summary), warnings: step.warnings.map(singleLine), state: 'waiting', result: null })),
				createdAt: now, expiresAt: now + expiresAfterMs, decidedAt: null, decidedVia: null, finishedAt: null, error: null,
			};
			entries.set(request.id, { owner, request, planned });
			forgetOldest(owner);
			const timer = setTimeout(() => expire(request.id), expiresAfterMs);
			timer.unref();
			timers.set(request.id, timer);
			audit(request.id, 'requested');
			return request;
		},
		decide(owner, id, decision, via) {
			const entry = owned(owner, id);
			if (entry?.request.state !== 'waiting') return false;
			clearTimeout(timers.get(id));
			timers.delete(id);
			const decidedAt = Date.now();
			if (decision === 'reject') {
				patch(id, { state: 'rejected', decidedAt, decidedVia: via, finishedAt: decidedAt });
				audit(id, 'rejected');
				return true;
			}
			patch(id, { state: 'running', decidedAt, decidedVia: via });
			audit(id, 'approved');
			lanes.set(owner, (lanes.get(owner) ?? Promise.resolve()).then(() => run(id)));
			return true;
		},
		get: (owner, id) => owned(owner, id)?.request ?? null,
		list: owner => [...entries.values()].filter(entry => entry.owner === owner).map(entry => entry.request).reverse(),
		async waitUntilFinished(owner, id, timeoutMs) {
			const entry = owned(owner, id);
			if (!entry || isFinished(entry.request)) return entry?.request ?? null;
			await new Promise<void>(resolve => {
				const timer = setTimeout(done, timeoutMs);
				function done(): void {
					clearTimeout(timer);
					listeners.get(id)?.delete(done);
					resolve();
				}
				listeners.set(id, (listeners.get(id) ?? new Set()).add(done));
			});
			return this.get(owner, id);
		},
		close() {
			for (const timer of timers.values()) clearTimeout(timer);
			timers.clear();
		},
	};
}

function isFinished(request: ChangeRequest | undefined): boolean {
	return request !== undefined && request.state !== 'waiting' && request.state !== 'running';
}
