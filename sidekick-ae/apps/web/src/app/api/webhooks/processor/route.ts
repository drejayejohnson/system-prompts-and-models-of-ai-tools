import { webhookBodySchema } from "@/lib/contracts";
import { syncJobOutcome } from "@/lib/jobs";
import { verifyWebhook } from "@/lib/webhook";
import { json } from "@/lib/http";

const PATH = "/api/webhooks/processor";

/**
 * Signed "job changed" notification from the processor. The payload carries no
 * state: after verification we re-read the job from Postgres and roll its
 * outcome up from there.
 */
export async function POST(req: Request) {
  const rawBody = await req.text();
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid_webhook" }, 400);
  }
  const parsed = webhookBodySchema.safeParse(body);
  if (!parsed.success) return json({ error: "invalid_webhook" }, 400);

  const result = await verifyWebhook({
    method: "POST",
    path: PATH,
    headers: req.headers,
    rawBody,
    bodyJobId: parsed.data.jobId,
  });
  if (!result.ok) {
    console.warn(`[webhook] rejected: ${result.reason}`);
    return json({ error: "invalid_webhook" }, 401);
  }

  await syncJobOutcome(result.jobId);
  return json({ ok: true });
}
