/** Ready-to-paste settings for AI clients. `key` is a placeholder until the user creates one. */
export interface Snippet { readonly key: string; readonly label: string; readonly note: string; readonly code: string }

export const KEY_PLACEHOLDER = 'YOUR_KEY';

export function snippetsFor(origin: string, key: string): readonly Snippet[] {
	const url = `${origin}/mcp`;
	const json = (value: unknown): string => JSON.stringify(value, null, 2);
	return [
		{
			key: 'claude-code', label: 'Claude Code', note: 'Run this once in a terminal.',
			code: `claude mcp add --transport http nifi ${url} --header "Authorization: Bearer ${key}"`,
		},
		{
			key: 'vscode', label: 'VS Code', note: 'Save as .vscode/mcp.json in your project, or add it to your user settings.',
			code: json({ servers: { nifi: { type: 'http', url, headers: { Authorization: `Bearer ${key}` } } } }),
		},
		{
			key: 'http', label: 'Other clients', note: 'Most clients read a file like this one. They need support for “streamable HTTP”.',
			code: json({ mcpServers: { nifi: { url, headers: { Authorization: `Bearer ${key}` } } } }),
		},
		{
			key: 'stdio', label: 'Command only', note: 'For clients that can only start a program. Run it on the computer where the NiFi Analyzer container runs, and adjust the container name.',
			code: json({ mcpServers: { nifi: { command: 'docker', args: ['exec', '-i', '-e', `NIFI_MCP_TOKEN=${key}`, 'nifi-analyzer', 'nifi-mcp'] } } }),
		},
	];
}
