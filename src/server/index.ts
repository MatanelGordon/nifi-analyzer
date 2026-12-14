import { describeError } from '../nifi/errors.js';
import { APP_VERSION, loadConfig, type AppConfig } from '../config.js';
import { createApp } from './app.js';

const SHUTDOWN_TIMEOUT_MS = 5000;

const config = readConfig();
const app = createApp(config);
const server = app.express.listen(config.port, config.host, error => {
	if (error) {
		console.error(`Could not listen on port ${config.port}: ${error.message}`);
		process.exit(1);
	}
	console.log(`NiFi Analyzer ${APP_VERSION} is ready on http://localhost:${config.port}`);
	console.log(`AI clients connect to http://localhost:${config.port}/mcp${config.mcp.readOnly ? ' (read-only)' : ''}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutDown);

function shutDown(): void {
	app.close();
	server.close(() => process.exit(0));
	server.closeIdleConnections();
	setTimeout(() => process.exit(0), SHUTDOWN_TIMEOUT_MS).unref();
}

function readConfig(): AppConfig {
	try {
		return loadConfig();
	} catch (error) {
		console.error(describeError(error));
		process.exit(1);
	}
}
