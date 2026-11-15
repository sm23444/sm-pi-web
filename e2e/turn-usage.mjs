import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { chromium } from "playwright";
import { checkStreamingMetrics } from "./streaming-metrics.mjs";

// Render the real components with synthetic usage; no session, provider or server is started.
const cssHook = registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  },
});
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { MessageView } = await jiti.import("../components/MessageView.tsx");
const { TurnUsageSummary } = await jiti.import("../components/TurnUsageSummary.tsx");
const { TranscriptNoticeLines } = await jiti.import("../components/TranscriptNotices.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { getLocalePlugin } = await jiti.import("@/lib/i18n/registry");
const { summarizeTurnUsage } = await jiti.import("@/lib/turn-usage");
cssHook.deregister();
const h = React.createElement;
const globals = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8").replace(/^@import[^\n]+/gm, "");
const summaryCss = readFileSync(new URL("../components/TurnUsageSummary.module.css", import.meta.url), "utf8");

const response = {
  role: "assistant", provider: "fixture", model: "model", timestamp: 2000, durationMs: 11833, stopReason: "stop",
  content: [{ type: "text", text: "This answer is complete. Its recorded output and request average stay visible after completion and reload." }],
  usage: { input: 14685, output: 213, cacheRead: 23648, cacheWrite: 0, cost: { total: 0 } },
};
const previous = { ...response, content: [], usage: { input: 10000, output: 890, cacheRead: 20000, cacheWrite: 0, cost: { total: 0 } } };
const usage = summarizeTurnUsage([previous, response], 0, 2);

function fixture(locale) {
  const messages = getLocalePlugin("en").messages;
  const original = { ...messages };
  Object.assign(messages, getLocalePlugin(locale).messages);
  try {
    const body = renderToStaticMarkup(h(I18nProvider, null,
      h("main", { style: { maxWidth: 820, margin: "24px auto", padding: "0 16px", minWidth: 0 } },
        h(MessageView, { message: response, modelNames: { "fixture:model": "Example model" }, hideUsage: true }),
        h(TranscriptNoticeLines, { notices: [{ kind: "cache_miss", missedTokens: 24000, missedCost: 0 }] }),
        h(TurnUsageSummary, { usage, partial: false, durationMs: 249000 }),
      ),
    ));
    return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><style>${globals}\n${summaryCss}\nhtml,body{height:auto;min-height:100%;overflow:visible}body{margin:0;font:14px/1.5 sans-serif;background:var(--bg);color:var(--text)}</style></head><body>${body}</body></html>`;
  } finally { Object.assign(messages, original); }
}

export async function checkTurnUsage(page, { artifacts } = {}) {
  for (const locale of ["en", "zh-CN", "zh-TW"]) {
    await page.setContent(fixture(locale));
    assert.equal(await page.locator("details").count(), 1);
    assert.equal(await page.locator("details").getAttribute("open"), null);
    await page.locator("summary").click();
    assert.equal(await page.locator("details").getAttribute("open"), "");
    assert.deepEqual(await page.locator("details dd").allTextContents(), ["24,685", "1,103", "43,648", "0", "—"]);
    assert.match(await page.locator("main").innerText(), /18\.0 t\/s/);
    assert.equal(await page.locator(".transcript-notices").count(), 1);
    const fits = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth <= innerWidth,
      summary: document.querySelector("details").scrollWidth <= document.querySelector("details").clientWidth,
    }));
    assert.deepEqual(fits, { page: true, summary: true }, `${locale}: content overflows`);
    // Completion markup can be rendered again from saved fields with no live state.
    const before = await page.locator("summary").innerText();
    await page.setContent(fixture(locale));
    assert.equal(await page.locator("summary").innerText(), before);
    await page.locator("summary").focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("details").getAttribute("open"), "");
    if (artifacts && locale === "zh-CN") {
      mkdirSync(artifacts, { recursive: true });
      await page.screenshot({ path: join(artifacts, `turn-usage-${page.viewportSize().width}.png`), fullPage: true });
    }
  }
  console.log(`PASS: completed metrics, expandable turn totals and notices at ${page.viewportSize().width}px`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
  try {
    for (const width of [1440, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      try {
        await page.setContent("<body></body>");
        await checkStreamingMetrics(page);
        await checkTurnUsage(page, { artifacts: process.env.PI_WEB_E2E_ARTIFACTS });
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
}
