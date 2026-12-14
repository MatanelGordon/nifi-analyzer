// Runs the server and the web page together, and stops both when either one ends.
import { spawn } from 'node:child_process';

const commands = [
	['tsx', ['watch', 'src/server/index.ts']],
	['vite', []],
];
const children = commands.map(([command, args]) => spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' }));
const stopAll = () => children.forEach(child => child.kill());

for (const child of children) {
	child.on('error', error => {
		console.error(`Could not start: ${error.message}. Run this with "pnpm dev".`);
		process.exitCode = 1;
		stopAll();
	});
	child.on('exit', code => {
		process.exitCode ||= code ?? 0;
		stopAll();
	});
}
process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
