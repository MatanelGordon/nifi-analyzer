#!/usr/bin/env node
/**
 * `nifi-mcp`: for AI clients that start a program instead of calling an address.
 *
 * It only passes messages on to the running NiFi Analyzer, so approvals, analyses and
 * the NiFi login stay in one place.
 */
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { isInitializeRequest, isJSONRPCRequest, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

const url = process.env.NIFI_MCP_URL || `http://127.0.0.1:${process.env.PORT || 3000}/mcp`;
const token = process.env.NIFI_MCP_TOKEN || process.env.MCP_TOKEN;

if (!token) {
	console.error('Set NIFI_MCP_TOKEN to the key from NiFi Analyzer, page Connect AI.');
	process.exit(1);
}

const INTERNAL_ERROR = -32603;
const local = new StdioServerTransport();
const remote = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
let initializeId: string | number | undefined;
/** Settles once NiFi Analyzer has opened the session. Anything sent earlier would be refused. */
let opened: Promise<void> = Promise.resolve();

const pass = (message: JSONRPCMessage): Promise<void> => {
	if (!isInitializeRequest(message) || !isJSONRPCRequest(message)) return opened.then(() => remote.send(message));
	initializeId = message.id;
	const sent = remote.send(message);
	opened = sent.catch(() => undefined);
	return sent;
};

local.onmessage = message => {
	pass(message).catch((error: unknown) => {
		console.error(`NiFi Analyzer at ${url}:`, describe(error));
		// Without an answer the client would wait forever.
		if (isJSONRPCRequest(message)) {
			void local.send({ jsonrpc: '2.0', id: message.id, error: { code: INTERNAL_ERROR, message: `NiFi Analyzer: ${describe(error)}` } });
		}
	});
};
remote.onmessage = message => {
	const version = negotiatedVersion(message);
	if (version) remote.setProtocolVersion(version);
	void local.send(message);
};
remote.onerror = error => console.error('NiFi Analyzer:', describe(error));
local.onclose = () => void remote.close().finally(() => process.exit(0));
process.stdin.on('end', () => void local.close());

await remote.start();
await local.start();

function negotiatedVersion(message: JSONRPCMessage): string | undefined {
	if (!('result' in message) || message.id !== initializeId) return undefined;
	const { protocolVersion } = message.result;
	return typeof protocolVersion === 'string' ? protocolVersion : undefined;
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
