/**
 * What other projects can use. The NiFi MCP server is built on this:
 * https://github.com/MatanelGordon/Apache-Nifi-MCP
 *
 * Everything here only reads. The client can also write, but nothing in this project does,
 * except for the provenance queries that NiFi wants to have created and deleted.
 */

// Talking to NiFi
export { createNiFiClient, REFUSED_LOGIN_PAUSE_MS, sleep, type NiFiClient, type NiFiClientOptions, type RequestOptions } from './nifi/client.js';
export { describeError, mayHaveHappened, NiFiError, type NiFiErrorKind } from './nifi/errors.js';
export { mapLimit } from './nifi/limiter.js';
export { toPort, toProcessGroup, toProcessor } from './nifi/normalize.js';
export { streamProvenance, type ProvenanceEvent, type ProvenanceQuery } from './nifi/provenance.js';
export { getBulletins, getCluster, getFlowStatus, getGroupFlow, getInfo, getStatusHistory, searchFlow } from './nifi/reads.js';
export type { GroupEntityDto, PortEntityDto, ProcessorEntityDto } from './nifi/dto.js';
export type * from './nifi/model.js';

// Analyses
export { createJobManager, TooManyAnalyses, type JobManager } from './analysis/jobs.js';
export { runQuery, SqlError } from './analysis/sql.js';
export { createLlmDoc, type LlmDoc } from './server/llm-doc.js';
export type { AnalysisDetails, AnalysisInfo, AnalysisReport, AnalysisRequest, ApiError, Finding, SessionInfo, SignInRequest, SqlResult, TableInfo } from './shared/api.js';

// Serving a page with the same sign-in
export { DEFAULT_PROVENANCE_EVENTS, findProjectRoot, flag, loadConfig, MAX_PROVENANCE_EVENTS, readSettings, type AppConfig } from './config.js';
export { createConnectionRegistry, openConnection, type Connection as NiFiConnection, type ConnectionRegistry } from './server/connections.js';
export { abortWithClient, HttpError, param, parse, REQUEST_HEADER, type Signed } from './server/http.js';
export { rateLimit } from './server/rate-limit.js';
export { serve, type App } from './server/serve.js';
export { createSignedApi } from './server/signed-api.js';
export { createWebApp } from './server/web-app.js';
