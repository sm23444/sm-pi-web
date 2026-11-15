import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { AssistantMessageHeader, MessageView } = await jiti.import("./MessageView.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Component, props)));
}

function header(props = {}) {
  return render(AssistantMessageHeader, { modelName: "Test Model", ...props });
}

const usage = { input: 840, output: 125, cacheRead: 0, cacheWrite: 0, cost: { total: 0.0036 } };
const message = {
  role: "assistant", provider: "test", model: "model", timestamp: 1000, durationMs: 2500,
  content: [{ type: "text", text: "Response" }], usage,
};

function messageHeader(props) {
  // The header is the first div inside the assistant message. Exclude the
  // footer so its per-response output count cannot make a header test pass.
  const html = render(MessageView, { message, ...props });
  return html.slice(html.indexOf(">") + 1, html.indexOf("</div>"));
}

test("live headers retain the estimator API and visibly mark estimates", () => {
  const html = header({ estimatedTokens: 1234567, tps: 12345.6 });
  assert.match(html, />1234567<\/span>/);
  assert.match(html, /≈/);
  assert.match(html, /12345\.6 t\/s/);
  assert.match(html, /Estimated token count while streaming/);
  assert.doesNotMatch(html, /request avg|first token/);
  assert.match(html, /min-height:calc\(1\.5em \+ 2px\)/);
  assert.match(html, /min-width:calc\(6ch \+ 1px\)/);
  assert.match(html, /min-width:calc\(9ch \+ 1px\)/);
  assert.doesNotMatch(header({ estimatedTokens: 0, tps: 20 }), /t\/s|≈/);
});

test("completed headers show actual output and the full request average", () => {
  const html = header({ outputTokens: 125, durationMs: 2500 });
  assert.match(html, />125<\/span>/);
  assert.match(html, /Actual output tokens for this model response/);
  assert.match(html, /50\.0 t\/s request avg/);
  assert.match(html, /including the first-token wait/);
  assert.doesNotMatch(html, /≈|Estimated token count/);
  // A stale live rate cannot stand in for the completed request's duration.
  assert.doesNotMatch(header({ outputTokens: 125, tps: 999 }), /t\/s/);
  assert.match(header({ outputTokens: 125, durationMs: 2500, estimatedTokens: 999, tps: 999 }), /50\.0 t\/s/);
});

test("zero output is actual usage while absent or invalid usage stays hidden", () => {
  const zero = header({ outputTokens: 0, durationMs: 2500 });
  assert.match(zero, />0<\/span>/);
  assert.match(zero, /0\.0 t\/s request avg/);
  assert.doesNotMatch(zero, /≈/);
  for (const outputTokens of [undefined, null, NaN, Infinity, -Infinity, -1, "125"]) {
    assert.doesNotMatch(header({ outputTokens, durationMs: 2500 }), /t\/s|Actual output tokens|≈/);
  }
});

test("missing, nonpositive, nonfinite and overflowing durations omit only the rate", () => {
  for (const durationMs of [undefined, null, 0, -1, NaN, Infinity, -Infinity, "2500", Number.MIN_VALUE]) {
    const html = header({ outputTokens: 125, durationMs });
    assert.match(html, />125<\/span>/);
    assert.doesNotMatch(html, /t\/s|request avg|NaN|Infinity/);
  }
  for (const tps of [NaN, Infinity, -Infinity, -1]) {
    assert.doesNotMatch(header({ estimatedTokens: 125, tps }), /t\/s|NaN|Infinity/);
  }
  // Multiplying tokens by 1000 first would overflow despite a finite quotient.
  assert.match(header({ outputTokens: Number.MAX_VALUE, durationMs: Number.MAX_VALUE }), /1000\.0 t\/s/);
});

test("MessageView uses recorded usage and duration after completion and history reload", () => {
  const completed = messageHeader();
  assert.match(completed, />125<\/span>/);
  assert.match(completed, /50\.0 t\/s request avg/);
  assert.equal(messageHeader({ message: JSON.parse(JSON.stringify(message)) }), completed);

  const old = messageHeader({ message: { ...message, durationMs: undefined }, prevTimestamp: 500 });
  assert.match(old, />125<\/span>/);
  assert.doesNotMatch(old, /t\/s/);
  assert.doesNotMatch(messageHeader({ message: { ...message, usage: undefined } }), /Actual output tokens|t\/s/);
  assert.match(messageHeader({ message: { ...message, usage: { ...usage, output: 0 } } }), />0<\/span>/);

  const live = messageHeader({ isStreaming: true });
  assert.match(live, /≈/);
  assert.match(live, />2<\/span>/); // Existing eight-character / 4 estimator, rounded.
  assert.doesNotMatch(live, /125|request avg|Actual output tokens/);
});

test("hideUsage suppresses footer usage and duration while retaining header metrics", () => {
  const shown = render(MessageView, { message, turnDurationMs: 9000 }).replace(/<[^>]*>/g, "");
  assert.match(shown, /↑840/);
  assert.match(shown, /↓125/);
  assert.match(shown, /0\.0036/);
  assert.match(shown, /9s/);

  const hidden = render(MessageView, { message, hideUsage: true, turnDurationMs: 9000 });
  assert.doesNotMatch(hidden, /↑|↓|0\.0036|9s/);
  assert.match(hidden, /50\.0 t\/s request avg/);
  assert.match(hidden, />125<\/span>/);
  assert.match(hidden, /Copy message/);
  assert.match(hidden, /Response/);
  const props = { message, turnDurationMs: 9000 };
  assert.equal(MessageView.compare(props, props), true);
  assert.equal(MessageView.compare(props, { ...props, hideUsage: true }), false);
  assert.equal(MessageView.compare({ ...props, hideUsage: true }, props), false);
});
