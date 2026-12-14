import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestId } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ChangeError } from '../changes/resolve.js';
import { connectFields, createGroupFields, createPortFields, importFlowFields, MAX_STEPS, setStateFields, stepSchema, type Step } from '../changes/steps.js';
import type { ChangeRequest } from '../shared/api.js';
import { answer, READ_ONLY, type McpContext, type RegisterTools } from './context.js';
import { approvalQuestion, change } from './format.js';

/** Below the one minute after which many AI clients give up on a call. */
const WAIT_FOR_WEB_APPROVAL_MS = 45_000;
const WAIT_FOR_RESULT_MS = 45_000;
/** The AI client shows its own question, so give the person time to read it. */
const CLIENT_QUESTION_TIMEOUT_MS = 10 * 60_000;

const ASKS_FIRST = 'The user is asked to approve before anything happens.';
const reason = z.string().max(500).optional().describe('Why this change helps, in one sentence. The person who approves sees it.');
const CHANGES = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
const ADDS = { ...CHANGES, destructiveHint: false } as const;

export const registerChangeTools: RegisterTools = (server, context) => {
	const run = (steps: readonly Step[], why: string | undefined, { requestId }: { readonly requestId: RequestId }) =>
		answer(() => requestChange({ server, requestId }, context, steps, why ?? null));

	server.registerTool('nifi_set_state', {
		title: 'Start, stop, enable or disable',
		description: `Starts, stops, enables or disables a processor, port, process group or controller service. ${ASKS_FIRST}`,
		inputSchema: { ...setStateFields, reason },
		annotations: CHANGES,
	}, ({ reason: why, ...fields }, call) => run([{ do: 'set_state', ...fields }], why, call));

	server.registerTool('nifi_create_group', {
		title: 'Create a process group',
		description: `Creates an empty process group on a free spot of the canvas. ${ASKS_FIRST}`,
		inputSchema: { ...createGroupFields, reason },
		annotations: ADDS,
	}, ({ reason: why, ...fields }, call) => run([{ do: 'create_group', ...fields }], why, call));

	server.registerTool('nifi_import_flow', {
		title: 'Import a flow from a bucket',
		description: `Adds a versioned flow from a NiFi Registry bucket as a new process group, not started. ${ASKS_FIRST}`,
		inputSchema: { ...importFlowFields, reason },
		annotations: ADDS,
	}, ({ reason: why, ...fields }, call) => run([{ do: 'import_flow', ...fields }], why, call));

	server.registerTool('nifi_create_port', {
		title: 'Create a port',
		description: `Creates an input or output port, through which a process group exchanges FlowFiles with its surroundings. ${ASKS_FIRST}`,
		inputSchema: { ...createPortFields, reason },
		annotations: ADDS,
	}, ({ reason: why, ...fields }, call) => run([{ do: 'create_port', ...fields }], why, call));

	server.registerTool('nifi_connect', {
		title: 'Draw an arrow between components',
		description: `Connects two components on the same canvas: processors, process groups, ports or funnels. For a process group it picks the right port, or creates one if you allow it. ${ASKS_FIRST}`,
		inputSchema: { ...connectFields, reason },
		annotations: ADDS,
	}, ({ reason: why, ...fields }, call) => run([{ do: 'connect', ...fields }], why, call));

	server.registerTool('nifi_apply_plan', {
		title: 'Several changes with one approval',
		description: `Runs several changes in order, with a single approval. Prefer this when a task needs more than one change. Give a step "as": "label" and later steps can use "$label" for what it created. Stops at the first step that fails. ${ASKS_FIRST}`,
		inputSchema: { steps: z.array(stepSchema).min(1).max(MAX_STEPS), reason },
		annotations: CHANGES,
	}, ({ steps, reason: why }, call) => run(steps, why, call));

	server.registerTool('nifi_change_status', {
		title: 'Status of a change',
		description: 'Whether a requested change was approved, and what it did. Waits a while for an answer.',
		inputSchema: { change_id: z.uuid() },
		annotations: READ_ONLY,
	}, ({ change_id }) => answer(async () => {
		const request = await context.approvals.waitUntilFinished(context.owner, change_id, WAIT_FOR_WEB_APPROVAL_MS);
		if (!request) throw new ChangeError('There is no change with this id.');
		return change(request);
	}));
};

/** The call of the AI client that is being answered. */
interface Call { readonly server: McpServer; readonly requestId: RequestId }

async function requestChange(call: Call, context: McpContext, steps: readonly Step[], why: string | null): Promise<string> {
	const { approvals, client, owner } = context;
	const { server } = call.server;
	const request = await approvals.request(owner, client, {
		steps, reason: why, requestedBy: server.getClientVersion()?.name ?? 'AI client',
	});
	const asksItself = context.approval === 'auto' && server.getClientCapabilities()?.elicitation !== undefined;
	// Both ways stay open: whichever answer comes first counts, and the other is ignored.
	if (asksItself) {
		await Promise.race([
			askInClient(call, context, request),
			approvals.waitUntilFinished(owner, request.id, CLIENT_QUESTION_TIMEOUT_MS),
		]);
	}
	const waitMs = asksItself ? WAIT_FOR_RESULT_MS : WAIT_FOR_WEB_APPROVAL_MS;
	return change(await approvals.waitUntilFinished(owner, request.id, waitMs) ?? request);
}

async function askInClient({ server, requestId }: Call, { approvals, owner }: McpContext, request: ChangeRequest): Promise<void> {
	try {
		const { action } = await server.server.elicitInput(
			{ mode: 'form', message: approvalQuestion(request), requestedSchema: { type: 'object', properties: {} } },
			// Sent as part of the answer to this call, because not every client keeps a second channel open.
			{ timeout: CLIENT_QUESTION_TIMEOUT_MS, relatedRequestId: requestId }
		);
		if (action === 'accept') approvals.decide(owner, request.id, 'approve', 'client');
		if (action === 'decline') approvals.decide(owner, request.id, 'reject', 'client');
		// Dismissed without an answer: it stays open in the web page.
	} catch (error) {
		console.error('The AI client could not ask for approval, so it has to be given in the web page:', error instanceof Error ? error.message : error);
	}
}
