/** NiFi's flow in a form the rest of the app can rely on: no optional maze, one name per idea. */
export type RunStatus = 'Running' | 'Stopped' | 'Invalid' | 'Disabled' | 'Validating' | 'Unknown';
export type ConnectableType =
	| 'PROCESSOR' | 'INPUT_PORT' | 'OUTPUT_PORT' | 'FUNNEL' | 'REMOTE_INPUT_PORT' | 'REMOTE_OUTPUT_PORT';

export interface Point { readonly x: number; readonly y: number }

export interface Bulletin {
	readonly level: string;
	readonly message: string;
	readonly sourceId: string | null;
	readonly sourceName: string | null;
	readonly groupId: string | null;
	readonly nodeAddress: string | null;
	/** As NiFi prints it: a time of day with the server's zone. */
	readonly time: string;
}

/** Totals over NiFi's rolling five minutes. */
export interface Throughput {
	readonly inCount: number;
	readonly inBytes: number;
	readonly outCount: number;
	readonly outBytes: number;
	readonly readBytes: number;
	readonly writtenBytes: number;
	readonly taskCount: number;
	readonly taskNanos: number;
	readonly activeThreads: number;
}

interface Component {
	readonly id: string;
	/** False when the NiFi user may not view it. Only its id and position are known then. */
	readonly readable: boolean;
	readonly name: string;
	readonly position: Point;
}

export interface Relationship { readonly name: string; readonly description: string; readonly autoTerminated: boolean }

export interface Processor extends Component {
	readonly kind: 'PROCESSOR';
	readonly groupId: string;
	/** Short name, such as InvokeHTTP. */
	readonly type: string;
	readonly status: RunStatus;
	readonly validationErrors: readonly string[];
	readonly runDurationMs: number;
	readonly concurrentTasks: number;
	readonly schedulingStrategy: string;
	readonly runSchedule: string;
	readonly execution: 'ALL_NODES' | 'PRIMARY_NODE';
	readonly penaltyDuration: string;
	readonly yieldDuration: string;
	readonly comments: string;
	readonly properties: Readonly<Record<string, string | null>>;
	readonly relationships: readonly Relationship[];
	readonly throughput: Throughput;
	readonly bulletins: readonly Bulletin[];
}

export interface Port extends Component {
	readonly kind: 'INPUT_PORT' | 'OUTPUT_PORT';
	readonly groupId: string;
	readonly status: RunStatus;
	readonly validationErrors: readonly string[];
	readonly throughput: Throughput;
}

export interface ProcessGroup extends Component {
	readonly kind: 'PROCESS_GROUP';
	readonly parentId: string | null;
	readonly comments: string;
	readonly running: number;
	readonly stopped: number;
	readonly invalid: number;
	readonly disabled: number;
	readonly inputPorts: number;
	readonly outputPorts: number;
	readonly queuedCount: number;
	readonly queuedBytes: number;
	readonly throughput: Throughput;
	readonly version: { readonly flowName: string; readonly version: string; readonly state: string } | null;
	readonly bulletins: readonly Bulletin[];
}

export interface Endpoint {
	readonly id: string;
	readonly groupId: string;
	readonly name: string;
	readonly type: ConnectableType;
}

export interface Connection {
	readonly id: string;
	readonly readable: boolean;
	readonly groupId: string;
	readonly name: string;
	readonly source: Endpoint;
	readonly destination: Endpoint;
	readonly relationships: readonly string[];
	readonly bends: readonly Point[];
	readonly backPressureCount: number | null;
	readonly backPressureSize: string | null;
	readonly expiration: string | null;
	readonly loadBalance: {
		readonly strategy: string;
		readonly partitionAttribute: string | null;
		readonly compression: string | null;
		readonly status: string | null;
	} | null;
	readonly queuedCount: number;
	readonly queuedBytes: number;
	/** How full the queue is against its back pressure limits, 0 to 100 or more. */
	readonly percentUsed: number;
	readonly percentUsedCount: number;
	readonly percentUsedBytes: number;
}

export interface Label extends Point { readonly id: string; readonly text: string; readonly width: number; readonly height: number; readonly color: string | null }
export interface RemoteGroup extends Component { readonly targetUri: string; readonly transmitting: boolean }
export interface Crumb { readonly id: string; readonly name: string }

export interface GroupFlow {
	readonly id: string;
	readonly name: string;
	readonly parentId: string | null;
	/** From the root group down to this one. */
	readonly path: readonly Crumb[];
	readonly groups: readonly ProcessGroup[];
	readonly processors: readonly Processor[];
	readonly ports: readonly Port[];
	readonly funnels: ReadonlyArray<{ readonly id: string; readonly position: Point }>;
	readonly remoteGroups: readonly RemoteGroup[];
	readonly labels: readonly Label[];
	readonly connections: readonly Connection[];
}

export interface StatusPoint {
	readonly timestamp: number;
	readonly averageLineageMs: number;
	readonly bytesWritten: number;
	readonly outputCount: number;
	readonly bytesTransferred: number;
	readonly flowFilesRemoved: number;
	readonly bytesRead: number;
	readonly taskNanos: number;
	readonly averageTaskNanos: number;
	readonly outputBytes: number;
	readonly taskCount: number;
	readonly inputBytes: number;
	readonly taskMillis: number;
	readonly inputCount: number;
}
export interface StatusHistory {
	readonly total: readonly StatusPoint[];
	/** Empty on a standalone NiFi. */
	readonly nodes: ReadonlyArray<{ readonly id: string; readonly address: string; readonly apiPort: number; readonly points: readonly StatusPoint[] }>;
}

export interface NiFiInfo { readonly version: string; readonly majorVersion: number; readonly timezone: string }
export interface ClusterInfo { readonly clustered: boolean; readonly connectedNodes: number; readonly totalNodes: number }
export interface FlowStatus {
	readonly activeThreads: number;
	readonly queuedCount: number;
	readonly queuedBytes: number;
	readonly running: number;
	readonly stopped: number;
	readonly invalid: number;
	readonly disabled: number;
}

export interface SearchHit {
	readonly kind: 'PROCESSOR' | 'PROCESS_GROUP' | 'INPUT_PORT' | 'OUTPUT_PORT' | 'CONNECTION' | 'FUNNEL' | 'CONTROLLER_SERVICE' | 'REMOTE_GROUP' | 'LABEL' | 'PARAMETER';
	readonly id: string;
	readonly name: string;
	readonly groupId: string | null;
	readonly groupName: string | null;
	readonly matches: readonly string[];
}
