import { expireStaleRows } from "@/lib/cleanup";
import { reconcileStaleJobs, syncUnsyncedJobs } from "@/lib/jobs";
import { hasBearerToken, json, unauthorized } from "@/lib/http";

/**
 * One reconciliation pass, meant to be called on a schedule by an operator
 * cron with RECONCILE_TOKEN: fails jobs past their deadline, rolls up finished
 * jobs whose webhook never arrived, and marks expired
 * upload sessions, assets and exports.
 */
export async function POST(req: Request) {
  if (!hasBearerToken(req, process.env.RECONCILE_TOKEN)) return unauthorized();
  const failedJobIds = await reconcileStaleJobs();
  const syncedJobIds = await syncUnsyncedJobs();
  const expired = await expireStaleRows();
  return json({ failedJobIds, syncedJobIds, ...expired });
}
