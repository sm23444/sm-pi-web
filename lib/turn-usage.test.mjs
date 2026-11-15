import assert from "node:assert/strict";
import test from "node:test";
import { summarizeTurnUsage } from "./turn-usage.ts";

const anchor = (customType = "user") => customType === "user"
  ? { role: "user", content: "hi" }
  : { role: "custom", customType, content: "anchor", display: true };
const usage = (overrides = {}) => ({ input: 100, output: 20, cacheRead: 300, cacheWrite: 40, cost: { total: 0.01 }, ...overrides });
const reply = (stats = usage(), extra = {}) => ({ role: "assistant", content: [], model: "m", provider: "p", usage: stats, ...extra });
const unknown = { assistantCount: 0, input: null, output: null, cacheRead: null, cacheWrite: null, cost: null };

test("sums original assistant responses over an inclusive-start, exclusive-end interval", () => {
  const messages = [
    anchor(), reply(),
    { role: "toolResult", toolCallId: "c", content: [], usage: usage({ input: 999 }) },
    { role: "custom", customType: "file-trigger", display: false, content: "go", usage: usage() },
    reply(usage({ input: 50, output: 10 }), { model: "other", provider: "other", stopReason: "error" }),
    anchor(), reply(usage({ input: 10_000 })),
  ];
  assert.deepEqual(summarizeTurnUsage(messages, 0, 5), {
    assistantCount: 2, input: 150, output: 30, cacheRead: 600, cacheWrite: 80, cost: 0.02,
  });
  assert.equal(summarizeTurnUsage(messages, 5, 7).input, 10_000);
  assert.equal(summarizeTurnUsage(messages, 4, 5).input, 50);
});

test("non-assistant anchors never contribute usage, even when carrying summary costs", () => {
  const messages = [{ ...anchor("compactionSummary"), usage: usage({ input: 999 }) }, reply()];
  assert.equal(summarizeTurnUsage(messages, 0, 2).input, 100);
});

test("a leading paged continuation includes the assistant at messages[0]", () => {
  const messages = [reply(), reply(), anchor(), reply()];
  assert.equal(summarizeTurnUsage(messages, 0, 2).assistantCount, 2);
  assert.equal(summarizeTurnUsage(messages, 0, 2).input, 200);
});

test("empty intervals and turns with no assistant usage remain unknown", () => {
  assert.deepEqual(summarizeTurnUsage([], 0, 0), unknown);
  assert.deepEqual(summarizeTurnUsage([anchor()], 0, 1), unknown);
  assert.deepEqual(summarizeTurnUsage([anchor(), reply()], 1, 1), unknown);
  assert.deepEqual(summarizeTurnUsage([anchor(), reply(undefined, { usage: undefined })], 0, 2), { ...unknown, assistantCount: 1 });
});

test("missing fields poison only their own totals, regardless of response order", () => {
  const incomplete = usage();
  delete incomplete.cacheWrite;
  incomplete.output = null;
  for (const responses of [[reply(), reply(incomplete)], [reply(incomplete), reply()]]) {
    assert.deepEqual(summarizeTurnUsage([anchor(), ...responses], 0, 3), {
      assistantCount: 2, input: 200, output: null, cacheRead: 600, cacheWrite: null, cost: 0.02,
    });
  }
  assert.equal(summarizeTurnUsage([anchor(), reply(), reply(undefined, { usage: undefined })], 0, 3).input, null);
});

test("recorded zero token counts remain known zeros", () => {
  assert.deepEqual(summarizeTurnUsage([anchor(), reply(usage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }))], 0, 2), {
    assistantCount: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0.01,
  });
});

test("unavailable, invalid and zero catalog costs do not imply a free request", () => {
  for (const cost of [undefined, null, {}, { total: 0 }, { total: NaN }, { total: Infinity }, { total: -1 }, { total: "0.01" }]) {
    const totals = summarizeTurnUsage([anchor(), reply(), reply(usage({ cost }))], 0, 3);
    assert.equal(totals.cost, null);
    assert.equal(totals.input, 200);
  }
});

test("invalid token values stay unknown independently and sums do not become infinity", () => {
  for (const input of [undefined, null, NaN, Infinity, -1, "100"]) {
    const totals = summarizeTurnUsage([anchor(), reply(usage({ input }))], 0, 2);
    assert.equal(totals.input, null);
    assert.equal(totals.output, 20);
  }
  assert.equal(summarizeTurnUsage([anchor(), reply(usage({ input: Number.MAX_VALUE })), reply(usage({ input: Number.MAX_VALUE }))], 0, 3).input, null);
});

test("raw final responses count once even when both thinking and answer are displayed", () => {
  const final = reply(usage(), { content: [{ type: "thinking", thinking: "check" }, { type: "text", text: "done" }] });
  const messages = [anchor(), reply(), final];
  const before = structuredClone(messages);
  // Display copies are deliberately not added to the raw interval.
  const processView = { ...final, content: final.content.slice(0, 1), usage: undefined };
  const answerView = { ...final, content: final.content.slice(1) };
  assert.equal(processView.content.length + answerView.content.length, final.content.length);
  const totals = summarizeTurnUsage(messages, 0, messages.length);
  assert.equal(totals.assistantCount, 2);
  assert.equal(totals.input, 200);
  assert.equal(totals.cost, 0.02);
  assert.deepEqual(messages, before);
});

test("native notice amounts and tool-result usage are not added to assistant estimates", () => {
  const message = reply(usage(), { transcriptNotices: [
    { kind: "cache_warm", cost: 10 }, { kind: "summary_cost", source: "compaction", cost: 20, tokens: 500 },
  ] });
  const totals = summarizeTurnUsage([anchor(), message, { role: "toolResult", content: [], toolCallId: "c", usage: usage() }], 0, 3);
  assert.equal(totals.cost, 0.01);
  assert.equal(totals.assistantCount, 1);
});

test("rejects invalid intervals instead of silently aggregating another turn", () => {
  const messages = [anchor(), reply()];
  for (const [start, end] of [[-1, 2], [0, 3], [2, 1], [3, 4], [0.5, 2], [0, NaN]]) {
    assert.throws(() => summarizeTurnUsage(messages, start, end), RangeError);
  }
});
