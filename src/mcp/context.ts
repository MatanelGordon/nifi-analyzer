import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { TooManyAnalyses, type JobManager } from '../analysis/jobs.js';
import type { ApprovalStore } from '../changes/approvals.js';
import { ChangeError } from '../changes/resolve.js';
import { SqlError } from '../analysis/sql.js';
import type { NiFiClient } from '../nifi/client.js';
import { NiFiError } from '../nifi/errors.js';

export interface McpContext {
	readonly owner: string;
	readonly client: NiFiClient;
	readonly jobs: JobManager;
	readonly approvals: ApprovalStore;
	readonly schemaDoc: () => Promise<string>;
	/** `auto`: let the AI client ask too. Only as trustworthy as that client. See ADR-0001. */
	readonly approval: 'web' | 'auto';
	readonly readOnly: boolean;
}

export type RegisterTools = (server: McpServer, context: McpContext) => void;

export const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

export function text(content: string): CallToolResult {
	return { content: [{ type: 'text', text: content }] };
}

/** Expected problems go back to the model as text it can act on. Anything else is a bug and is logged. */
export async function answer(work: () => Promise<string>): Promise<CallToolResult> {
	try {
		return text(await work());
	} catch (error) {
		const expected = error instanceof ChangeError || error instanceof NiFiError || error instanceof SqlError || error instanceof TooManyAnalyses;
		if (!expected) console.error('MCP tool failed:', error);
		return { ...text(error instanceof Error ? error.message : 'Something went wrong.'), isError: true };
	}
}
