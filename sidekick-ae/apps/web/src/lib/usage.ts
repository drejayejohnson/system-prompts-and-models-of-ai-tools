import { Prisma, type UsageType } from "@prisma/client";
import { prisma } from "./prisma";

/**
 * Price table used to snapshot an estimated cost onto each UsageEvent.
 *
 * Only OpenAI's published whisper-1 rate is built in. Claude prices differ per
 * model and change over time, so they are supplied via USAGE_PRICING_JSON, e.g.
 *   {"claude-opus-5-6": {"inputPerMTokUsd": 4, "outputPerMTokUsd": 20}}
 * Cached input tokens are billed at other rates; they are counted in
 * inputTokens and broken out in metadata, so the estimate is an upper bound.
 * A model with no entry is recorded with cost 0 and metadata.priced = false,
 * never with a guessed price.
 */
export interface ModelPrice {
  perMinuteUsd?: number;
  inputPerMTokUsd?: number;
  outputPerMTokUsd?: number;
}

const BUILT_IN_PRICES: Record<string, ModelPrice> = {
  "whisper-1": { perMinuteUsd: 0.006 },
};

export function loadPricing(env: Record<string, string | undefined> = process.env): Record<string, ModelPrice> {
  const raw = env.USAGE_PRICING_JSON;
  if (!raw) return BUILT_IN_PRICES;
  try {
    return { ...BUILT_IN_PRICES, ...(JSON.parse(raw) as Record<string, ModelPrice>) };
  } catch {
    return BUILT_IN_PRICES;
  }
}

export interface UsageInput {
  userId: string;
  projectId: string;
  jobId?: string;
  type: UsageType;
  provider: string;
  model?: string;
  transcribedSeconds?: number;
  inputTokens?: number;
  outputTokens?: number;
  storageBytes?: bigint;
  metadata?: Record<string, unknown>;
}

export function estimateCostUsd(
  input: Pick<UsageInput, "model" | "transcribedSeconds" | "inputTokens" | "outputTokens">,
  pricing = loadPricing()
): { costUsd: Prisma.Decimal; priced: boolean } {
  const price = input.model ? pricing[input.model] : undefined;
  if (!price) return { costUsd: new Prisma.Decimal(0), priced: false };
  let cost = new Prisma.Decimal(0);
  if (price.perMinuteUsd !== undefined && input.transcribedSeconds !== undefined) {
    cost = cost.add(new Prisma.Decimal(input.transcribedSeconds).div(60).mul(price.perMinuteUsd));
  }
  if (price.inputPerMTokUsd !== undefined && input.inputTokens !== undefined) {
    cost = cost.add(new Prisma.Decimal(input.inputTokens).div(1_000_000).mul(price.inputPerMTokUsd));
  }
  if (price.outputPerMTokUsd !== undefined && input.outputTokens !== undefined) {
    cost = cost.add(new Prisma.Decimal(input.outputTokens).div(1_000_000).mul(price.outputPerMTokUsd));
  }
  return { costUsd: cost.toDecimalPlaces(6), priced: true };
}

export async function recordUsage(input: UsageInput, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const { costUsd, priced } = estimateCostUsd(input);
  return db.usageEvent.create({
    data: {
      userId: input.userId,
      projectId: input.projectId,
      jobId: input.jobId,
      type: input.type,
      provider: input.provider,
      model: input.model,
      transcribedSeconds: input.transcribedSeconds,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      storageBytes: input.storageBytes,
      estimatedCostUsdDecimal: costUsd,
      metadataJson: { ...input.metadata, priced } as Prisma.InputJsonValue,
    },
  });
}
