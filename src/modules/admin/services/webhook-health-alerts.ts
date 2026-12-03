import type { WebhookHealthSummary } from "../../tenants/index.js";
import type { AlertService } from "./alert-service.js";

const ERROR_PARAM_LIMIT = 200;
const USERNAME_SAMPLE_COUNT = 5;

function errorParam(value: string | null): string {
  return (value ?? "—").slice(0, ERROR_PARAM_LIMIT);
}

/** Translates tenant webhook-health results into instance-level deduplicated alerts. */
export function createWebhookHealthAlertHandler(
  alerts: AlertService,
): (summary: WebhookHealthSummary) => Promise<void> {
  return async (summary) => {
    for (const problem of summary.problems.filter((entry) => entry.isPrimary)) {
      if (problem.kind === "revoked") {
        await alerts.raise({
          kind: "primary_bot_revoked",
          key: problem.botId,
          severity: "critical",
          params: { username: problem.username },
        });
      } else {
        await alerts.raise({
          kind: "primary_bot_webhook_error",
          key: problem.botId,
          severity: "critical",
          params: { username: problem.username, error: errorParam(problem.lastErrorMessage) },
        });
      }
    }

    const tenantProblems = summary.problems.filter((entry) => !entry.isPrimary);
    if (tenantProblems.length === 0) return;
    await alerts.raise({
      kind: "tenant_bots_problems",
      key: "tenant-bots",
      severity: "warning",
      params: {
        webhookErrors: tenantProblems.filter((entry) => entry.kind === "webhook_error").length,
        revoked: tenantProblems.filter((entry) => entry.kind === "revoked").length,
        usernames: tenantProblems
          .slice(0, USERNAME_SAMPLE_COUNT)
          .map((entry) => `@${entry.username}`)
          .join(", "),
      },
    });
  };
}
