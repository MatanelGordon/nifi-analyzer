import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { createJobManager } from '../../src/analysis/jobs.js';
import { createApprovalStore, type ApprovalOptions, type ApprovalStore } from '../../src/changes/approvals.js';
import type { McpContext } from '../../src/mcp/context.js';
import { createMcpServer } from '../../src/mcp/server.js';
import type { Resources } from './cleanup.js';
import { clientFor } from './client.js';
import type { FakeNiFi } from './fake-nifi.js';

/** Answers the question an AI client shows its user. */
export type Person = (question: string) => ElicitResult['action'] | Promise<ElicitResult['action']>;

export interface Ai {
	readonly client: Client;
	/** Runs a tool and returns what the model gets to read. */
	call(tool: string, input?: Readonly<Record<string, unknown>>): Promise<{ readonly text: string; readonly isError: boolean }>;
	/** The questions shown to the person, in order. */
	readonly questions: readonly string[];
}

/** An AI client with the protocol's own SDK. Without a person it cannot show questions. */
export async function connectWith(resources: Resources, transport: Transport, person?: Person): Promise<Ai> {
	const questions: string[] = [];
	const client = new Client({ name: 'test client', version: '1.0.0' }, { capabilities: person ? { elicitation: {} } : {} });
	if (person) {
		client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
			questions.push(params.message);
			const action = await person(params.message);
			return { action, ...(action === 'accept' && { content: {} }) };
		});
	}
	await client.connect(transport);
	resources.defer(() => client.close());
	return {
		client, questions,
		async call(tool, input = {}) {
			const result = await client.callTool({ name: tool, arguments: { ...input } });
			const content = result.content as ReadonlyArray<{ readonly type: string; readonly text?: string }>;
			return { text: content.map(part => part.text ?? '').join('\n'), isError: result.isError === true };
		},
	};
}

/** Over HTTP, as a real AI client connects. */
export function connectTo(resources: Resources, url: string, token: string, options: { readonly person?: Person; readonly fetch?: typeof fetch } = {}): Promise<Ai> {
	const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
		requestInit: { headers: { Authorization: `Bearer ${token}` } }, ...(options.fetch && { fetch: options.fetch }),
	});
	return connectWith(resources, transport as Transport, options.person);
}

export interface DirectOptions extends Partial<Pick<McpContext, 'approval' | 'readOnly'>> {
	readonly person?: Person;
	readonly approvalOptions?: ApprovalOptions;
	/** Replaces the 45 seconds a call waits for an answer in the page. */
	readonly patienceMs?: number;
}

/** Without HTTP in between, which lets a test reach the approvals and shorten the waiting. */
export async function connectDirectly(resources: Resources, nifi: FakeNiFi, options: DirectOptions = {}) {
	const jobs = createJobManager({ dataDir: resources.tempDir(), ttlMs: 3_600_000, maxParallel: 2 });
	const approvals = createApprovalStore(options.approvalOptions);
	resources.defer(jobs.close);
	resources.defer(approvals.close);
	const { patienceMs } = options;
	const impatient: ApprovalStore = patienceMs === undefined ? approvals : {
		...approvals,
		waitUntilFinished: (owner, id, timeoutMs) => approvals.waitUntilFinished(owner, id, Math.min(timeoutMs, patienceMs)),
	};
	const server = createMcpServer({
		owner: 'owner', client: clientFor(nifi), jobs, approvals: impatient, schemaDoc: async () => '# The guide',
		approval: options.approval ?? 'auto', readOnly: options.readOnly ?? false,
	});
	const [near, far] = InMemoryTransport.createLinkedPair();
	await server.connect(near);
	const ai = await connectWith(resources, far, options.person);
	return { ...ai, jobs, approvals };
}
