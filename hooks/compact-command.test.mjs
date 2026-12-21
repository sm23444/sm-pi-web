import assert from "node:assert/strict";
import test from "node:test";
import { interpolateMessage } from "../lib/i18n/format.ts";
import { zhCNLocale } from "../lib/i18n/messages/zh-CN.ts";
import { deferred, refusal, renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

const zh = (key, params) => interpolateMessage(zhCNLocale.messages[key], params);

test("/auto-compact reports both changes in the interface language", async (t) => {
  let enabled = false;
  const { hook, step, notices } = await renderSession(t, {
    props: { t: zh },
    server: { commands: {
      get_state: () => ({ autoCompactionEnabled: enabled }),
      set_auto_compaction: (command) => { enabled = command.enabled; },
    } },
  });
  for (const [expected, message] of [[true, "已开启自动上下文压缩"], [false, "已关闭自动上下文压缩"]]) {
    const result = await hook.result.handleBuiltinSlashCommand("/auto-compact");
    await step();
    assert.equal(enabled, expected);
    assert.deepEqual(result, { handled: true, message });
    assert.deepEqual(notices().at(-1), { type: "success", message });
  }
});

test("/name and /copy localize validation errors, not server errors", async (t) => {
  const { hook } = await renderSession(t, {
    props: { t: zh },
    server: { commands: { set_session_name: () => refusal("Server rejected name") } },
  });
  const run = hook.result.handleBuiltinSlashCommand;
  assert.equal((await run("/name")).error, "用法：/name <名称>");
  assert.equal((await run("/copy")).error, "没有可复制的助手回复");
  assert.equal((await run("/name Plans")).error, "Server rejected name");
});

// `/compact` must not hold the composer hostage. runBuiltinCommand keeps the
// composer's <fieldset> disabled until the builtin command resolves, and a
// manual compaction is a blocking POST for the whole compaction, so awaiting it
// in the command handler left the input box dead until a remount. The command
// completes at once and runs the compaction detached (the Compact button's
// handleCompact), which reports itself: Compacting status, Stop compaction,
// result banner, error.

async function setup(t, { session, props = {} } = {}) {
  const restored = [];
  // The compact POST blocks for the whole compaction, as the real one does.
  const compaction = deferred();
  // The session read after the compaction, held so the test can look in between.
  const reads = [];
  const chatInputRef = { current: { prependText: (text) => restored.push(text), rekeyDraft() {} } };
  const harness = await renderSession(t, {
    ...(session === undefined ? {} : { session }),
    props: { chatInputRef, ...props },
    server: { commands: { compact: () => compaction.promise } },
  });
  harness.server.read = (sid) => {
    const read = deferred();
    reads.push({ sid, resolve: () => read.resolve(sessionRead(sid)) });
    return read.promise;
  };
  const compacts = () => harness.commands().filter((command) => command.type === "compact");
  return { ...harness, restored, reads, compacts, compaction };
}

test("/compact completes at once and runs the compaction detached", async (t) => {
  const { hook, emit, step, notices, compacts, compaction, reads } = await setup(t);
  // An earlier compaction's banner is still up.
  await emit({ type: "compaction_end", reason: "threshold", result: { tokensBefore: 9, estimatedTokensAfter: 3 } });
  for (const read of reads.splice(0)) read.resolve();
  await step();
  assert.deepEqual(hook.result.compactResult, { reason: "threshold", tokensBefore: 9, estimatedTokensAfter: 3 });

  // The compact POST never resolves within this await: the command must still return.
  assert.deepEqual(await hook.result.handleBuiltinSlashCommand("/compact"), { handled: true, action: "compact" });
  await step();
  // No completion notice: the compaction's own UI is the answer.
  assert.deepEqual(notices(), []);
  // The detached compaction started and holds the Compacting state meanwhile.
  assert.equal(hook.result.isCompacting, true);
  assert.deepEqual(compacts().map((command) => command.type), ["compact"]);
  // The reset at the start.
  assert.equal(hook.result.compactResult, null);

  compaction.resolve({ tokensBefore: 10, estimatedTokensAfter: 4 });
  await step();
  // The compaction's own result banner.
  assert.deepEqual(hook.result.compactResult, { reason: "manual", tokensBefore: 10, estimatedTokensAfter: 4 });
  // The compacted history is read again, and the compaction waits for that read.
  assert.deepEqual(reads.map((read) => read.sid), ["s1"]);
  assert.equal(hook.result.isCompacting, true);
  assert.equal(hook.result.loading, false,
    "refreshing the compacted history must not unmount the focused composer with a loading screen");
  reads[0].resolve();
  await step();
  assert.equal(hook.result.isCompacting, false);
  assert.equal(hook.result.loading, false);
});

test("/compact passes its instructions to the detached compaction", async (t) => {
  const { hook, step, compacts, compaction, reads } = await setup(t);
  assert.deepEqual(await hook.result.handleBuiltinSlashCommand("/compact keep the tests"), { handled: true, action: "compact" });
  await step();
  assert.equal(compacts()[0].customInstructions, "keep the tests");
  compaction.resolve({});
  await step();
  for (const read of reads) read.resolve();
  await step();
});

test("/compact gives its instructions back when the compaction fails", async (t) => {
  const { hook, step, restored, compaction } = await setup(t);
  await hook.result.handleBuiltinSlashCommand("/compact keep the tests");
  await step();
  compaction.resolve(refusal("Nothing to compact (session too small)"));
  await step();
  assert.equal(hook.result.compactError, "Nothing to compact (session too small)");
  assert.equal(hook.result.isCompacting, false);
  assert.deepEqual(restored, ["/compact keep the tests"]);
});

// A fresh composer's session gets its sidebar row once the read after a command
// finds it (promoteNewSession), as after its first prompt. Before loadSession said
// what its read came to, a successful read without the state answered null, and
// neither /compact nor /name promoted the session.
test("a fresh composer's /compact gives its new session a sidebar row", async (t) => {
  const created = [];
  const { hook, step, compaction, reads } = await setup(t, { session: null, props: { onSessionCreated: (row) => created.push(row.id) } });
  await hook.result.handleBuiltinSlashCommand("/compact");
  await step();
  compaction.resolve({ tokensBefore: 10, estimatedTokensAfter: 4 });
  await step();
  for (const read of reads) read.resolve();
  await step();
  assert.deepEqual(created, ["s1"]);
});

test("a fresh composer's /name gives its new session a sidebar row", async (t) => {
  const created = [];
  const { hook, step } = await renderSession(t, {
    session: null,
    props: { t: zh, chatInputRef: { current: { rekeyDraft() {} } }, onSessionCreated: (row) => created.push(row.id) },
    server: { commands: { set_session_name: () => null } },
  });
  // A command needs the session: a fresh composer starts it first (ensure_session).
  const result = await hook.result.handleBuiltinSlashCommand("/name Plans");
  await step();
  assert.deepEqual(result, { handled: true, message: "会话已重命名为「Plans」" });
  assert.deepEqual(created, ["s1"]);
});

test("a read that does not find the session promotes nothing", async (t) => {
  const created = [];
  const { hook, step, server } = await renderSession(t, {
    session: null,
    props: { chatInputRef: { current: { rekeyDraft() {} } }, onSessionCreated: (row) => created.push(row.id) },
    server: { commands: { set_session_name: () => null } },
  });
  server.read = () => new Response("", { status: 404 });
  await hook.result.handleBuiltinSlashCommand("/name Plans");
  await step();
  assert.deepEqual(created, []);
});
