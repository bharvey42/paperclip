import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { and, desc, eq } from "drizzle-orm";
import { heartbeatRuns, inboxDismissals, joinRequests } from "@paperclipai/db";
import { sidebarBadgeService } from "../services/sidebar-badges.js";
import { accessService } from "../services/access.js";
import { dashboardService } from "../services/dashboard.js";
import { approvalService } from "../services/approvals.js";
import { issueService } from "../services/issues.js";
import { collapseDuplicatePendingHumanJoinRequests } from "../lib/join-request-dedupe.js";
import { assertCompanyAccess } from "./authz.js";

const INBOX_BADGE_HEARTBEAT_RUN_LIMIT = 200;
const INBOX_BADGE_ISSUE_LIMIT = 500;
const INBOX_ISSUE_STATUSES = "backlog,todo,in_progress,in_review,blocked,done";

function buildDismissedAtByKey(
  dismissals: Array<{ itemKey: string; dismissedAt: Date | string }>,
): Map<string, number> {
  return new Map(
    dismissals.map((dismissal) => [dismissal.itemKey, new Date(dismissal.dismissedAt).getTime()]),
  );
}

export function inboxStatusRoutes(db: Db) {
  const router = Router();
  const badges = sidebarBadgeService(db);
  const access = accessService(db);
  const dashboard = dashboardService(db);
  const approvals = approvalService(db);
  const issues = issueService(db);

  router.get("/companies/:companyId/inbox-status", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const actor = req.actor;

    let canApproveJoins = false;
    if (actor.type === "board") {
      canApproveJoins =
        actor.source === "local_implicit" ||
        Boolean(actor.isInstanceAdmin) ||
        (await access.canUser(companyId, actor.userId, "joins:approve"));
    } else if (actor.type === "agent" && actor.agentId) {
      canApproveJoins = await access.hasPermission(companyId, "agent", actor.agentId, "joins:approve");
    }

    const visibleJoinRequests = canApproveJoins
      ? collapseDuplicatePendingHumanJoinRequests(
        await db
          .select({
            id: joinRequests.id,
            requestType: joinRequests.requestType,
            status: joinRequests.status,
            requestingUserId: joinRequests.requestingUserId,
            requestEmailSnapshot: joinRequests.requestEmailSnapshot,
            updatedAt: joinRequests.updatedAt,
            createdAt: joinRequests.createdAt,
          })
          .from(joinRequests)
          .where(and(eq(joinRequests.companyId, companyId), eq(joinRequests.status, "pending_approval")))
      ).map(({ id, updatedAt, createdAt }) => ({
        id,
        updatedAt,
        createdAt,
      }))
      : [];

    const dismissedAtByKey =
      actor.type === "board" && actor.userId
        ? await db
          .select({ itemKey: inboxDismissals.itemKey, dismissedAt: inboxDismissals.dismissedAt })
          .from(inboxDismissals)
          .where(and(eq(inboxDismissals.companyId, companyId), eq(inboxDismissals.userId, actor.userId)))
          .then(buildDismissedAtByKey)
        : new Map<string, number>();

    const [badgeCounts, summary, pendingApprovals, myIssues, failedRuns] = await Promise.all([
      badges.get(companyId, {
        dismissals: dismissedAtByKey,
        joinRequests: visibleJoinRequests,
      }),
      dashboard.summary(companyId),
      approvals.list(companyId),
      issues.list(companyId, {
        touchedByUserId: "me",
        inboxArchivedByUserId: "me",
        status: INBOX_ISSUE_STATUSES,
        limit: INBOX_BADGE_ISSUE_LIMIT,
        sortField: "updated",
        sortDir: "desc",
      }),
      db
        .select()
        .from(heartbeatRuns)
        .where(
          and(
            eq(heartbeatRuns.companyId, companyId),
            eq(heartbeatRuns.status, "error"),
          ),
        )
        .orderBy(desc(heartbeatRuns.createdAt))
        .limit(INBOX_BADGE_HEARTBEAT_RUN_LIMIT),
    ]);

    const hasFailedRuns = badgeCounts.failedRuns > 0;
    const alertsCount =
      (summary.agents.error > 0 && !hasFailedRuns ? 1 : 0) +
      (summary.costs.monthBudgetCents > 0 && summary.costs.monthUtilizationPercent >= 80 ? 1 : 0);
    badgeCounts.inbox = badgeCounts.failedRuns + alertsCount + badgeCounts.joinRequests + badgeCounts.approvals;

    res.json({
      badgeCounts,
      summary,
      pendingApprovals,
      joinRequests: visibleJoinRequests,
      myIssues,
      failedRuns,
    });
  });

  return router;
}
