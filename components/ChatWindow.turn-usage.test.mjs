import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";
import { createJiti } from "jiti";

const modulePath = (relative) => fileURLToPath(new URL(relative, import.meta.url))
  .replaceAll("\\", "/").replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" }, tsconfigPaths: true,
  alias: {
    [modulePath("../hooks/useAgentSession")]: modulePath("./__fixtures__/chat-window-turns.mjs"),
    [modulePath("./TurnUsageSummary.module.css")]: modulePath("./__fixtures__/turn-usage-styles.mjs"),
  },
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const cssHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return { url: new URL("./__fixtures__/turn-usage-styles.mjs", import.meta.url).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { ChatWindow } = await jiti.import("./ChatWindow.tsx");
cssHook.deregister();
const usage = (output) => ({ input: 100, output, cacheRead: 200, cacheWrite: 0, cost: { total: 0.01 } });
const user = { role: "user", content: "Question", timestamp: 1_000 };
const reply = (content, output = 20) => ({
  role: "assistant", provider: "test", model: "model", timestamp: 2_000, durationMs: 2_000,
  stopReason: "stop", content, usage: usage(output),
});
const text = (value) => ({ type: "text", text: value });
const thinking = { type: "thinking", thinking: "Recorded reasoning" };

function render(messages, props = {}) {
  globalThis.__piWebTurnFixture = { messages, ...props };
  try {
    return renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(ChatWindow, {
      session: { id: "fixture-session", cwd: "/fixture", path: "/fixture/session.jsonl" },
      newSessionCwd: null, newSessionDraftKey: null,
    })));
  } finally { delete globalThis.__piWebTurnFixture; }
}
function summaries(html) { return [...html.matchAll(/<details class="turn-usage-root">/g)]; }

test("a completed answer keeps request speed and one expandable turn total", () => {
  const html = render([user, reply([text("Final answer")])]);
  assert.equal(summaries(html).length, 1);
  assert.match(html, /10\.0 t\/s request avg/);
  assert.match(html, /took 3s/);
  assert.match(html, /Turn totals/);
  assert.doesNotMatch(html, /↑100 ↓20 R200 \$0\.0100/);
});

test("multiple requests and a split final answer are counted once outside collapsed process details", () => {
  const html = render([user, reply([thinking], 30), reply([thinking, text("Final answer")], 20)]);
  assert.equal(summaries(html).length, 1);
  assert.match(html, /Output: <\/span><span aria-hidden="true">↓<\/span>50/);
  assert.ok(html.indexOf("turn-usage-root") > html.indexOf("Final answer"));
});

test("thinking-only completion and errors still retain their turn summary", () => {
  for (const response of [reply([thinking]), { ...reply([]), stopReason: "error", errorMessage: "Provider error" }]) {
    assert.equal(summaries(render([user, response])).length, 1);
  }
});

test("a paged continuation is partial and never invents an anchor duration", () => {
  const html = render([reply([text("Continued answer")])], { hasEarlierMessages: true });
  assert.equal(summaries(html).length, 1);
  assert.match(html, /Turn totals \(partial\)/);
  assert.match(html, /Earlier messages in this turn are not loaded/);
  assert.doesNotMatch(html, /took \d+s/);
});

test("only finished turns get totals while a later turn is running", () => {
  const messages = [user, reply([text("Finished answer")]), { ...user, timestamp: 5_000 }, reply([thinking])];
  const html = render(messages, { agentRunning: true });
  assert.equal(summaries(html).length, 1);
  assert.equal(summaries(render([user, reply([thinking])], { isStreaming: true })).length, 0);
});
