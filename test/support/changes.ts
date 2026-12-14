import { createApprovalStore } from '../../src/changes/approvals.js';
import { planSteps } from '../../src/changes/plan.js';
import { stepSchema, type Step } from '../../src/changes/steps.js';
import type { NiFiClient } from '../../src/nifi/client.js';
import type { ChangeRequest } from '../../src/shared/api.js';

/** Steps as a caller writes them, with the defaults filled in. */
export const steps = (...written: readonly object[]): Step[] => written.map(step => stepSchema.parse(step));

/** What the person who approves would read. */
export async function preview(client: NiFiClient, ...written: readonly object[]): Promise<{ readonly summaries: readonly string[]; readonly warnings: readonly string[] }> {
	const planned = await planSteps(client, steps(...written));
	return { summaries: planned.map(step => step.summary), warnings: planned.flatMap(step => step.warnings) };
}

/** Asks for a change, approves it right away and waits for the end. */
export async function carryOut(client: NiFiClient, ...written: readonly object[]): Promise<ChangeRequest> {
	const store = createApprovalStore();
	try {
		const { id } = await store.request('tester', client, { steps: steps(...written), reason: null, requestedBy: 'a test' });
		store.decide('tester', id, 'approve', 'web');
		const finished = await store.waitUntilFinished('tester', id, 10_000);
		if (!finished) throw new Error('The change is gone.');
		return finished;
	} finally {
		store.close();
	}
}
