/**
 * The parts of NiFi's REST responses we read. Everything NiFi leaves out when the
 * user lacks permission, or that only one major version sends, is optional.
 */
export interface PositionDto { readonly x?: number; readonly y?: number }
export interface PermissionsDto { readonly canRead?: boolean; readonly canWrite?: boolean }
export interface RevisionDto { readonly version?: number; readonly clientId?: string }

export interface BulletinEntityDto {
	readonly id?: number;
	readonly groupId?: string;
	readonly sourceId?: string;
	readonly timestamp?: string;
	readonly nodeAddress?: string;
	readonly canRead?: boolean;
	readonly bulletin?: {
		readonly level?: string;
		readonly message?: string;
		readonly category?: string;
		readonly sourceId?: string;
		readonly sourceName?: string;
		readonly groupId?: string;
		readonly timestamp?: string;
	};
}

interface EntityDto {
	readonly id?: string;
	readonly revision?: RevisionDto;
	readonly position?: PositionDto;
	readonly permissions?: PermissionsDto;
	readonly bulletins?: readonly BulletinEntityDto[];
}

export interface PropertyDescriptorDto {
	readonly name?: string;
	readonly displayName?: string;
	readonly defaultValue?: string | null;
	readonly sensitive?: boolean;
	readonly required?: boolean;
}

export interface ProcessorConfigDto {
	readonly properties?: Readonly<Record<string, string | null>>;
	readonly descriptors?: Readonly<Record<string, PropertyDescriptorDto | { readonly propertyDescriptor?: PropertyDescriptorDto }>>;
	readonly sensitiveDynamicPropertyNames?: readonly string[];
	readonly schedulingPeriod?: string;
	readonly schedulingStrategy?: string;
	readonly executionNode?: string;
	readonly penaltyDuration?: string;
	readonly yieldDuration?: string;
	readonly runDurationMillis?: number;
	readonly concurrentlySchedulableTaskCount?: number;
	readonly comments?: string;
}

export interface ComponentSnapshotDto {
	readonly name?: string;
	readonly type?: string;
	readonly runStatus?: string;
	readonly flowFilesIn?: number;
	readonly bytesIn?: number;
	readonly flowFilesOut?: number;
	readonly bytesOut?: number;
	readonly bytesRead?: number;
	readonly bytesWritten?: number;
	readonly taskCount?: number;
	readonly tasksDurationNanos?: number;
	readonly activeThreadCount?: number;
	readonly flowFilesQueued?: number;
	readonly bytesQueued?: number;
	readonly percentUseCount?: number;
	readonly percentUseBytes?: number;
}

export interface ProcessorEntityDto extends EntityDto {
	readonly component?: {
		readonly id?: string;
		readonly name?: string;
		readonly type?: string;
		readonly parentGroupId?: string;
		readonly state?: string;
		readonly validationStatus?: string;
		readonly validationErrors?: readonly string[];
		readonly inputRequirement?: string;
		readonly relationships?: ReadonlyArray<{ readonly name?: string; readonly description?: string; readonly autoTerminate?: boolean }>;
		readonly config?: ProcessorConfigDto;
	};
	readonly status?: { readonly name?: string; readonly runStatus?: string; readonly groupId?: string; readonly aggregateSnapshot?: ComponentSnapshotDto };
}

export interface PortEntityDto extends EntityDto {
	readonly portType?: string;
	readonly component?: {
		readonly name?: string;
		readonly type?: string;
		readonly state?: string;
		readonly parentGroupId?: string;
		readonly validationErrors?: readonly string[];
	};
	readonly status?: { readonly name?: string; readonly runStatus?: string; readonly aggregateSnapshot?: ComponentSnapshotDto };
}

export interface GroupEntityDto extends EntityDto {
	readonly component?: {
		readonly name?: string;
		readonly parentGroupId?: string;
		readonly comments?: string;
		readonly versionControlInformation?: { readonly flowName?: string; readonly version?: number | string; readonly state?: string };
	};
	readonly status?: { readonly name?: string; readonly aggregateSnapshot?: ComponentSnapshotDto };
	readonly runningCount?: number;
	readonly stoppedCount?: number;
	readonly invalidCount?: number;
	readonly disabledCount?: number;
	readonly inputPortCount?: number;
	readonly outputPortCount?: number;
	readonly versionedFlowState?: string;
}

export interface ConnectableDto {
	readonly id?: string;
	readonly groupId?: string;
	readonly name?: string;
	readonly type?: string;
}

export interface ConnectionEntityDto extends EntityDto {
	readonly sourceId?: string;
	readonly sourceGroupId?: string;
	readonly sourceType?: string;
	readonly destinationId?: string;
	readonly destinationGroupId?: string;
	readonly destinationType?: string;
	readonly bends?: readonly PositionDto[];
	readonly component?: {
		readonly name?: string;
		readonly parentGroupId?: string;
		readonly source?: ConnectableDto;
		readonly destination?: ConnectableDto;
		readonly selectedRelationships?: readonly string[];
		readonly backPressureObjectThreshold?: number;
		readonly backPressureDataSizeThreshold?: string;
		readonly flowFileExpiration?: string;
		readonly loadBalanceStrategy?: string | null;
		readonly loadBalancePartitionAttribute?: string | null;
		readonly loadBalanceCompression?: string | null;
		readonly loadBalanceStatus?: string | null;
	};
	readonly status?: {
		readonly name?: string;
		readonly sourceName?: string;
		readonly destinationName?: string;
		readonly aggregateSnapshot?: ComponentSnapshotDto & { readonly sourceName?: string; readonly destinationName?: string };
	};
}

export interface LabelEntityDto extends EntityDto {
	readonly dimensions?: { readonly width?: number; readonly height?: number };
	readonly component?: {
		readonly label?: string;
		readonly width?: number;
		readonly height?: number;
		readonly style?: Readonly<Record<string, string>>;
	};
}

export interface RemoteGroupEntityDto extends EntityDto {
	readonly component?: { readonly name?: string; readonly targetUri?: string; readonly transmitting?: boolean };
	readonly status?: { readonly name?: string };
}

export interface BreadcrumbDto {
	readonly id?: string;
	readonly breadcrumb?: { readonly id?: string; readonly name?: string };
	readonly parentBreadcrumb?: BreadcrumbDto;
}

export interface GroupFlowResponse {
	readonly processGroupFlow?: {
		readonly id?: string;
		readonly parentGroupId?: string;
		readonly breadcrumb?: BreadcrumbDto;
		readonly flow?: {
			readonly processGroups?: readonly GroupEntityDto[];
			readonly remoteProcessGroups?: readonly RemoteGroupEntityDto[];
			readonly processors?: readonly ProcessorEntityDto[];
			readonly inputPorts?: readonly PortEntityDto[];
			readonly outputPorts?: readonly PortEntityDto[];
			readonly connections?: readonly ConnectionEntityDto[];
			readonly labels?: readonly LabelEntityDto[];
			readonly funnels?: readonly EntityDto[];
		};
	};
}

export interface StatusMetricsDto {
	readonly averageLineageDuration?: number;
	readonly bytesWritten?: number;
	readonly outputCount?: number;
	readonly bytesTransferred?: number;
	readonly flowFilesRemoved?: number;
	readonly bytesRead?: number;
	readonly taskNanos?: number;
	readonly averageTaskNanos?: number;
	readonly outputBytes?: number;
	readonly taskCount?: number;
	readonly inputBytes?: number;
	readonly taskMillis?: number;
	readonly inputCount?: number;
}
export interface StatusSnapshotDto { readonly timestamp?: number; readonly statusMetrics?: StatusMetricsDto }
export interface StatusHistoryResponse {
	readonly statusHistory?: {
		readonly aggregateSnapshots?: readonly StatusSnapshotDto[];
		readonly nodeSnapshots?: ReadonlyArray<{
			readonly nodeId?: string;
			readonly address?: string;
			readonly apiPort?: number;
			readonly statusSnapshots?: readonly StatusSnapshotDto[];
		}>;
	};
	readonly canRead?: boolean;
}
