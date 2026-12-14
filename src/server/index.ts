import { APP_VERSION, loadConfig } from '../config.js';
import { createApp } from './app.js';
import { serve } from './serve.js';

serve({ loadConfig, createApp, greeting: (_config, address) => `NiFi Analyzer ${APP_VERSION} is ready on ${address}` });
