import type { Approval, DashboardSummary, HeartbeatRun, Issue, JoinRequest, SidebarBadges } from "@paperclipai/shared";
import { api } from "./client";

export interface InboxStatusResponse {
  badgeCounts: SidebarBadges;
  summary: DashboardSummary;
  pendingApprovals: Approval[];
  joinRequests: Pick<JoinRequest, "id" | "updatedAt" | "createdAt">[];
  myIssues: Issue[];
  failedRuns: HeartbeatRun[];
}

export const inboxStatusApi = {
  get: (companyId: string) => api.get<InboxStatusResponse>(`/companies/${companyId}/inbox-status`),
};
