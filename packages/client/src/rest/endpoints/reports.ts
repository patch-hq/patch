import type { ReportView } from '@patch/wire';
import { request } from '../request.js';

/** Reports (spec/01 § Reports). The open list arrives live as `reports.state`; these are the rest. */
export const reportsApi = {
  getReport: (id: string) => request<ReportView>(`/api/reports/${encodeURIComponent(id)}`),
  markReportDone: (id: string) =>
    request<ReportView>(`/api/reports/${encodeURIComponent(id)}/done`, {
      method: 'POST',
      repeatable: true,
    }),
  /** Every open report of a chat done: its Inbox card was handled. */
  markChatReportsDone: (chatId: string) =>
    request<{ done: string[] }>('/api/reports/done', {
      method: 'POST',
      repeatable: true,
      body: { chatId },
    }),
};
