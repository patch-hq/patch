import type { ReportView } from '@patch/wire';
import { request } from '../request.js';

/** Reports (spec/01 § Reports). The open list arrives live as `reports.state`; these are the rest. */
export const reportsApi = {
  getReport: (id: string) => request<ReportView>(`/api/reports/${encodeURIComponent(id)}`),
  /** Done reports, newest done first, those done before `before` (ms). */
  listDoneReports: (before?: number, limit = 30) =>
    request<{ reports: ReportView[]; more: boolean }>(
      `/api/reports?done=true&limit=${limit}${before === undefined ? '' : `&before=${before}`}`,
    ),
  markReportDone: (id: string) =>
    request<ReportView>(`/api/reports/${encodeURIComponent(id)}/done`, { method: 'POST' }),
  /** Every open report of a chat done: Triage handled its card. */
  markChatReportsDone: (chatId: string) =>
    request<{ done: string[] }>('/api/reports/done', { method: 'POST', body: { chatId } }),
};
