/** The contract between the server and the web UI. Types only: nothing here runs. */
import type { Bulletin, ClusterInfo, FlowStatus, GroupFlow, NiFiInfo, StatusPoint } from '../nifi/model.js';
import type { NiFiErrorKind } from '../nifi/errors.js';

export type { Bulletin, ClusterInfo, FlowStatus, GroupFlow, NiFiInfo, StatusPoint };
export type {
	ConnectableType, Connection, Crumb, Endpoint, Label, Point, Port, ProcessGroup, Processor, RemoteGroup, RunStatus, SearchHit, Throughput,
} from '../nifi/model.js';

export interface ApiError { readonly error: string; readonly kind?: NiFiErrorKind | 'signed-out' | 'invalid' | 'busy' }

export interface AppInfo {
	readonly version: string;
	readonly defaultUrl: string | null;
	readonly verifyTlsByDefault: boolean;
	readonly defaultProvenanceEvents: number;
	readonly maxProvenanceEvents: number;
	readonly analysisTtlHours: number;
	/** Where changes are approved: only on this page (`web`), or also in the AI client (`auto`). */
	readonly approval: 'web' | 'auto';
}

export interface SignInRequest { readonly url: string; readonly username: string; readonly password: string; readonly verifyTls: boolean }

export interface SessionInfo {
	/**
	 * Names this sign-in, without giving access to it. The page sends it back with every request, so
	 * that a tab never acts on a NiFi that another tab has signed in to since.
	 */
	readonly key: string;
	readonly url: string;
	readonly username: string;
	readonly nifi: NiFiInfo;
}

export interface LiveStatus { readonly flow: FlowStatus; readonly cluster: ClusterInfo; readonly at: number }

// --- Analyses ---------------------------------------------------------------

export type AnalysisState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type AnalysisStep = 'connect' | 'groups' | 'metrics' | 'bulletins' | 'provenance' | 'finish';

export interface AnalysisRequest {
	readonly groupId: string;
	/** 0 turns provenance off. */
	readonly provenanceEvents: number;
	readonly provenanceHours?: number | undefined;
}

export interface AnalysisSummary {
	readonly groupName: string;
	readonly groups: number;
	readonly processors: number;
	readonly connections: number;
	readonly events: number;
	readonly issues: number;
}

export interface LogLine { readonly seq: number; readonly at: number; readonly level: 'info' | 'warning' | 'error'; readonly text: string }

export interface AnalysisInfo {
	readonly id: string;
	readonly state: AnalysisState;
	readonly request: AnalysisRequest;
	readonly createdAt: number;
	readonly finishedAt: number | null;
	readonly expiresAt: number | null;
	readonly step: AnalysisStep | null;
	readonly steps: readonly AnalysisStep[];
	readonly done: number;
	readonly total: number | null;
	readonly summary: AnalysisSummary | null;
	readonly error: string | null;
	readonly sizeBytes: number | null;
}

export interface AnalysisDetails extends AnalysisInfo { readonly log: readonly LogLine[] }

export type Severity = 'critical' | 'warning' | 'info';
export type FindingKind =
	| 'back-pressure' | 'overloaded' | 'errors' | 'invalid' | 'unread-queue' | 'queue-wait' | 'uneven-nodes';

export interface ComponentRef {
	readonly id: string;
	readonly name: string;
	readonly type: string;
	readonly groupId: string | null;
	readonly groupPath: string;
}

export interface Finding {
	readonly id: string;
	readonly severity: Severity;
	readonly kind: FindingKind;
	readonly title: string;
	/** What was measured. */
	readonly detail: string;
	/** What to try. */
	readonly advice: string;
	readonly component: ComponentRef;
	/** The component's group and every group around it, inside the analysis. */
	readonly groupIds: readonly string[];
	/** The connection to highlight, when the finding is about a queue. */
	readonly connectionId: string | null;
}

export interface ProcessorRow extends ComponentRef {
	readonly status: string;
	readonly concurrentTasks: number;
	readonly tasks: number;
	readonly averageTaskMs: number;
	/** Share of the available task time that was used, 0 to 1. */
	readonly load: number;
	readonly inCount: number;
	readonly outCount: number;
	readonly bytesRead: number;
	readonly bytesWritten: number;
	readonly averageLineageMs: number;
}

export interface QueueRow {
	readonly id: string;
	readonly name: string;
	readonly groupId: string | null;
	readonly groupPath: string;
	readonly source: string;
	readonly destination: string;
	readonly queuedCount: number;
	readonly queuedBytes: number;
	readonly percentUsed: number;
}

export interface IssueRow { readonly step: string; readonly component: string | null; readonly message: string }

export interface AnalysisReport {
	readonly info: Readonly<Record<string, string | null>>;
	readonly findings: readonly Finding[];
	/** Busiest first. Very large flows are cut off, see `totals`. */
	readonly processors: readonly ProcessorRow[];
	/** Fullest first. Very large flows are cut off, see `totals`. */
	readonly queues: readonly QueueRow[];
	readonly totals: { readonly processors: number; readonly queues: number };
	readonly issues: readonly IssueRow[];
}

export interface SqlResult {
	readonly columns: readonly string[];
	readonly rows: ReadonlyArray<ReadonlyArray<string | number | null>>;
	readonly truncated: boolean;
	readonly durationMs: number;
}

export interface TableInfo { readonly name: string; readonly rows: number; readonly columns: ReadonlyArray<{ readonly name: string; readonly type: string }> }
export interface ExampleQuery { readonly title: string; readonly description: string; readonly sql: string }
export interface QueryHelp { readonly tables: readonly TableInfo[]; readonly examples: readonly ExampleQuery[] }

// --- Changes and AI access ---------------------------------------------------

export type ChangeState = 'waiting' | 'rejected' | 'expired' | 'running' | 'done' | 'failed';

export interface ChangeStepInfo {
	/** One sentence in plain words, such as: Stop processor "Slow enrich" in NiFi Flow / Deliver. */
	readonly summary: string;
	readonly warnings: readonly string[];
	readonly state: 'waiting' | 'running' | 'done' | 'failed' | 'skipped';
	readonly result: string | null;
}

export interface ChangeRequest {
	readonly id: string;
	readonly state: ChangeState;
	readonly reason: string | null;
	/** Name the AI client gave itself. */
	readonly requestedBy: string;
	readonly steps: readonly ChangeStepInfo[];
	readonly createdAt: number;
	readonly expiresAt: number;
	readonly decidedAt: number | null;
	readonly decidedVia: 'web' | 'client' | null;
	readonly finishedAt: number | null;
	readonly error: string | null;
}

export interface McpTokenInfo { readonly active: boolean; readonly createdAt: number | null; readonly lastUsedAt: number | null; readonly readOnly: boolean }
export interface NewMcpToken { readonly token: string }
