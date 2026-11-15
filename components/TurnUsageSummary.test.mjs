import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  },
});
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { TurnUsageSummary } = await jiti.import("./TurnUsageSummary.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { getLocalePlugin } = await jiti.import("@/lib/i18n/registry");
const { translateMessage } = await jiti.import("@/lib/i18n/format");
const { formatTurnDuration } = await jiti.import("@/lib/turn-duration");
const t = (key, params) => translateMessage("en", key, { en: getLocalePlugin("en").messages }, params);
const escapeHtml = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#x27;");
const known = { assistantCount: 2, input: 12345, output: 120, cacheRead: 23456, cacheWrite: 78, cost: 0.01234 };
const render = (props = {}) => renderToStaticMarkup(React.createElement(
  I18nProvider, null, React.createElement(TurnUsageSummary, { usage: known, partial: false, ...props }),
));
const summary = (html) => html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)[1];

test("starts collapsed with compact input/output/cache read and exposes exact labeled details", () => {
  const html = render();
  assert.match(html, /^<details class="root">/);
  assert.doesNotMatch(html, /\bopen=/);
  const row = summary(html);
  for (const text of [t("turnUsage.title"), "12k", "120", "23k"]) assert.ok(row.includes(escapeHtml(text)), text);
  assert.doesNotMatch(row, /\$|>78</);
  for (const field of ["input", "output", "cacheRead", "cacheWrite", "cost"]) {
    assert.ok(html.includes(`<dt>${escapeHtml(t(`turnUsage.${field}`))}</dt>`), field);
  }
  assert.ok(html.includes(">12,345</dd>"));
  assert.ok(html.includes(">23,456</dd>"));
  assert.ok(html.includes(escapeHtml(t("turnUsage.catalogEstimateNote"))));
});

test("partial continuations identify their scope in the row and expanded explanation", () => {
  const html = render({ partial: true });
  assert.ok(summary(html).includes(escapeHtml(t("turnUsage.partialTitle"))));
  assert.ok(html.includes(escapeHtml(t("turnUsage.partialNote"))));
  assert.ok(!render().includes(`<p class="note">${escapeHtml(t("turnUsage.partialNote"))}</p>`));
});

test("unknown usage never displays an invented zero cost, while real zero tokens remain visible", () => {
  const html = render({ usage: { ...known, input: null, output: 0, cacheRead: 0, cost: null } });
  assert.ok(summary(html).includes(escapeHtml(t("turnUsage.unknown"))));
  assert.match(summary(html), /↓<\/span>0<\/span>/);
  assert.match(summary(html), /R<\/span>0<\/span>/);
  assert.ok(html.includes(escapeHtml(t("turnUsage.unknownCostNote"))));
  assert.doesNotMatch(html, /\$/);
});

test("uses the existing duration formatter, including zero, only when a duration is supplied", () => {
  for (const durationMs of [0, 185000]) {
    const expected = t("chat.turnDuration", { time: formatTurnDuration(durationMs) });
    assert.ok(summary(render({ durationMs })).includes(escapeHtml(expected)));
  }
  assert.doesNotMatch(render(), /class="duration"/);
});

test("omits duration for partial turns and invalid values even if a caller supplies one", () => {
  for (const durationMs of [undefined, NaN, Infinity, -1]) {
    assert.doesNotMatch(render({ durationMs }), /class="duration"/);
  }
  assert.doesNotMatch(render({ partial: true, durationMs: 185000 }), /class="duration"/);
});

test("tiny positive estimates do not round to a displayed free request", () => {
  const html = render({ usage: { ...known, cost: 0.00000001 } });
  assert.match(html, /\$0\.00000001/);
  assert.ok(html.includes(escapeHtml(t("turnUsage.catalogEstimateNote"))));
});

test("does not add a summary for an interval with no assistant responses", () => {
  assert.equal(render({ usage: { ...known, assistantCount: 0 } }), "");
});
