import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const SERVER = process.env.NIFI_ANALYZER_SERVER ?? 'http://localhost:3000';
const folder = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
	root: folder('web'),
	plugins: [react()],
	build: {
		outDir: folder('dist/web'),
		emptyOutDir: true,
		// Small files would otherwise become data: addresses, which the page's security policy refuses for fonts.
		assetsInlineLimit: 0,
	},
	server: {
		port: 5173,
		proxy: Object.fromEntries(['/api', '/mcp', '/llm.md'].map(path => [path, SERVER])),
	},
});
