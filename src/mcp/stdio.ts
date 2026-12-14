#!/usr/bin/env node
/**
 * `nifi-mcp`: for AI clients that start a program instead of calling an address.
 *
 * It only passes messages on to the running NiFi Analyzer, so approvals, analyses and
 * the NiFi login stay in one place.
 */
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { isInitializeRequest, isJSONRPCRequest, type JSONRPCMessage, type JSONRPCRequest } from '@modelcontextprotocol/sdk/types.js';

const url = process.env.NIFI_MCP_URL || `http://127.0.0.1:${process.env.PORT || 3000}/mcp`;
const token = process.env.NIFI_MCP_TOKEN || process.env.MCP_TOKEN;

if (!token) {
	console.error('Set NIFI_MCP_TOKEN to the key from NiFi Analyzer, page Connect AI.');
	process.exit(1);
}

const INTERNAL_ERROR = -32603;
const SESSION_GONE = 404;
const REOPEN_ID = 'nifi-mcp-reopen';

const local = new StdioServerTransport();
let remote = connectRemote();
let initialize: JSONRPCRequest | null = null;
/** Settles once NiFi Analyzer has opened the session. Anything sent earlier would be refused. */
let opened: Promise<unknown> = Promise.resolve();

function connectRemote(): StreamableHTTPClientTransport {
	const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
	transport.onmessage = message => {
		const version = negotiatedVersion(message);
		if (version) transport.setProtocolVersion(version);
		// The answer to a handshake the AI client knows nothing about.
		if ('id' in message && message.id === REOPEN_ID) return;
		void local.send(message);
	};
	transport.onerror = error => console.error('NiFi Analyzer:', describe(error));
	return transport;
}

async function pass(message: JSONRPCMessage): Promise<void> {
	if (isInitializeRequest(message) && isJSONRPCRequest(message)) {
		initialize = message;
		const sent = remote.send(message);
		opened = sent.catch(() => undefined);
		return sent;
	}
	await opened;
	const usedBefore = remote;
	try {
		await remote.send(message);
	} catch (error) {
		if (!initialize || !(error instanceof StreamableHTTPError) || error.code !== SESSION_GONE) throw error;
		if (remote === usedBefore) opened = reopen(initialize);
		await opened;
		await remote.send(message);
	}
}

/** NiFi Analyzer was restarted and no longer knows the session. The AI client need not notice. */
async function reopen(handshake: JSONRPCRequest): Promise<void> {
	// The lost one is left to end by itself, because other calls may still wait for their answer on it.
	remote = connectRemote();
	await remote.start();
	await remote.send({ ...handshake, id: REOPEN_ID });
	await remote.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
}

local.onmessage = message => {
	pass(message).catch((error: unknown) => {
		console.error(`NiFi Analyzer at ${url}:`, describe(error));
		// Without an answer the client would wait forever.
		if (isJSONRPCRequest(message)) {
			void local.send({ jsonrpc: '2.0', id: message.id, error: { code: INTERNAL_ERROR, message: `NiFi Analyzer: ${describe(error)}` } });
		}
	});
};
local.onclose = () => void remote.close().finally(() => process.exit(0));
process.stdin.on('end', () => void local.close());

await remote.start();
await local.start();

function negotiatedVersion(message: JSONRPCMessage): string | undefined {
	if (!('result' in message) || (message.id !== initialize?.id && message.id !== REOPEN_ID)) return undefined;
	const { protocolVersion } = message.result;
	return typeof protocolVersion === 'string' ? protocolVersion : undefined;
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
