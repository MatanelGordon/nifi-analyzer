import { request, send } from './request.js';
import type {
	AnalysisDetails, AnalysisInfo, AnalysisReport, AnalysisRequest, AppInfo, GroupFlow, LiveStatus, QueryHelp, SearchHit, SqlResult, StatusPoint,
} from './types.js';

const id = encodeURIComponent;

export const api = {
	app: () => request<AppInfo>('/api/app'),

	status: (signal?: AbortSignal, isRepeat?: boolean) => request<LiveStatus>('/api/status', { signal, isRepeat }),
	group: (groupId: string, signal?: AbortSignal, isRepeat?: boolean) => request<GroupFlow>(`/api/groups/${id(groupId)}`, { signal, isRepeat }),
	history: (processorId: string, signal?: AbortSignal) => request<StatusPoint[]>(`/api/processors/${id(processorId)}/history`, { signal }),
	search: (text: string, signal?: AbortSignal) => request<SearchHit[]>(`/api/search?q=${id(text)}`, { signal }),

	analyses: (signal?: AbortSignal, isRepeat?: boolean) => request<AnalysisInfo[]>('/api/analyses', { signal, isRepeat }),
	startAnalysis: (body: AnalysisRequest) => request<AnalysisInfo>('/api/analyses', { method: 'POST', body }),
	analysis: (analysisId: string, after: number, signal?: AbortSignal, isRepeat?: boolean) =>
		request<AnalysisDetails>(`/api/analyses/${id(analysisId)}?after=${after}`, { signal, isRepeat }),
	cancelAnalysis: (analysisId: string) => request<null>(`/api/analyses/${id(analysisId)}/cancel`, { method: 'POST' }),
	removeAnalysis: (analysisId: string) => request<null>(`/api/analyses/${id(analysisId)}`, { method: 'DELETE' }),
	report: (analysisId: string, signal?: AbortSignal) => request<AnalysisReport>(`/api/analyses/${id(analysisId)}/report`, { signal }),
	queryHelp: (analysisId: string, signal?: AbortSignal) => request<QueryHelp>(`/api/analyses/${id(analysisId)}/query-help`, { signal }),
	query: (analysisId: string, sql: string, signal?: AbortSignal) =>
		request<SqlResult>(`/api/analyses/${id(analysisId)}/query`, { method: 'POST', body: { sql }, signal }),
	downloadUrl: (analysisId: string) => `/api/analyses/${id(analysisId)}/download`,

	schemaText: async () => (await send('/llm.md', {})).text(),
} as const;
