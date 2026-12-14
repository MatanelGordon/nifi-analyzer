import type { Express } from 'express';
import { describeError } from '../nifi/errors.js';

export interface App { readonly express: Express; close(): void }

export interface ServeOptions<Config> {
	readonly loadConfig: () => Config;
	readonly createApp: (config: Config) => App;
	/** Said once the app answers. */
	readonly greeting: (config: Config, address: string) => string;
}

const SHUTDOWN_TIMEOUT_MS = 5000;

/** Runs an app until the process is asked to stop. Wrong settings end it with one clear message. */
export function serve<Config extends { readonly port: number; readonly host: string }>({ loadConfig, createApp, greeting }: ServeOptions<Config>): void {
	const config = orExit(loadConfig);
	const app = createApp(config);
	const server = app.express.listen(config.port, config.host, error => {
		if (error) {
			console.error(`Could not listen on port ${config.port}: ${error.message}`);
			process.exit(1);
		}
		console.log(greeting(config, `http://localhost:${config.port}`));
	});

	const shutDown = (): void => {
		app.close();
		server.close(() => process.exit(0));
		server.closeIdleConnections();
		setTimeout(() => process.exit(0), SHUTDOWN_TIMEOUT_MS).unref();
	};
	for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutDown);
}

function orExit<T>(work: () => T): T {
	try {
		return work();
	} catch (error) {
		console.error(describeError(error));
		process.exit(1);
	}
}
