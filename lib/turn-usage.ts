import type { AgentMessage } from "./types";

/** Null means at least one response has no trustworthy value, or there are no responses. */
export interface TurnUsage {
  assistantCount: number;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  /** USD from the recorded catalog estimates, not an invoice or subscription charge. */
  cost: number | null;
}

function nonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function add(total: number | null, value: unknown): number | null {
  const known = nonNegative(value);
  return total === null || known === null ? null : nonNegative(total + known);
}

/**
 * Aggregate assistant responses in original messages[startInclusive, endExclusive).
 * Use the existing turn's groupStartIdx and exclusive end, including messages[0]
 * for a leading paged continuation. Pass partial=true to TurnUsageSummary for
 * such a continuation when earlier history exists.
 *
 * Call once per turn on the stored messages, BEFORE getFinalAnswerViews splits the
 * last response into process/answer copies. Those views are not separate requests.
 * Includes error/aborted responses and extension-triggered replies in this interval;
 * excludes tool-result usage, native notices and out-of-conversation usage entries.
 * Missing fields propagate independently, so a known subtotal never looks complete.
 * Does not mutate messages, infer prices, or calculate duration.
 */
export function summarizeTurnUsage(
  messages: readonly AgentMessage[],
  startInclusive: number,
  endExclusive: number,
): TurnUsage {
  if (
    !Number.isInteger(startInclusive) || !Number.isInteger(endExclusive)
    || startInclusive < 0 || endExclusive < startInclusive || endExclusive > messages.length
  ) {
    throw new RangeError("Turn usage requires an inclusive start and exclusive end within the original messages");
  }

  const totals: TurnUsage = { assistantCount: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  for (let idx = startInclusive; idx < endExclusive; idx++) {
    const message = messages[idx];
    if (message.role !== "assistant") continue;
    totals.assistantCount += 1;
    const usage = message.usage;
    totals.input = add(totals.input, usage?.input);
    totals.output = add(totals.output, usage?.output);
    totals.cacheRead = add(totals.cacheRead, usage?.cacheRead);
    totals.cacheWrite = add(totals.cacheWrite, usage?.cacheWrite);
    // Zero also represents unavailable catalog pricing, so it cannot establish a free request.
    const cost = nonNegative(usage?.cost?.total);
    totals.cost = add(totals.cost, cost !== null && cost > 0 ? cost : null);
  }
  if (totals.assistantCount === 0) {
    return { assistantCount: 0, input: null, output: null, cacheRead: null, cacheWrite: null, cost: null };
  }
  return totals;
}
