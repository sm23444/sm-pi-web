import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { setImmediate as settle, setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url);
const projectCommandEnv = await jiti.import("./project-command-env.ts");

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("./terminal-manager.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

// Only this VM sees the fake clock. Native PTYs always use real timers in a child.
function fakeManager({ platform = "win32", ready = true } = {}) {
  const timers = new Set();
  const handlers = new Map();
  const kills = [];
  const deferred = [];
  let exitListener;
  const pty = {
    onData() {},
    onExit(listener) { exitListener = listener; },
    kill(...args) {
      kills.push(args);
      const close = () => {
        if (platform === "win32" && args[0]) throw new Error("Signals not supported on windows.");
      };
      if (ready) close();
      else deferred.push(close);
    },
  };
  const sandbox = {
    exports: {},
    process: { platform, env: {}, once: (event, listener) => handlers.set(event, listener) },
    require(id) {
      if (id === "node-pty") return { spawn: () => pty };
      if (id === "@earendil-works/pi-coding-agent") return { getPowerShellConfig: () => ({ shell: "powershell.exe" }) };
      if (id === "./paths") return { samePath: (a, b) => a === b };
      if (id === "./project-command-env") return projectCommandEnv;
      return require(id);
    },
    setTimeout(callback, ms) {
      const timer = { callback, ms, unref() {} };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
  };
  runInNewContext(outputText, sandbox);
  const manager = sandbox.exports;
  const id = manager.createTerminal("D:\\workspace", 80, 24);
  return {
    manager, id, timers, handlers, kills,
    record: sandbox.__piWebTerminals.get(id),
    exit: () => exitListener({ exitCode: 0 }),
    becomeReady() { ready = true; deferred.splice(0).forEach((close) => close()); },
    fire(timer) { timers.delete(timer); timer.callback(); },
  };
}

async function waitUntil(predicate, message, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, message);
    await delay(25);
  }
}

function pidGone(pid) {
  try { process.kill(pid, 0); return false; }
  catch (error) {
    if (error.code === "ESRCH") return true;
    throw error;
  }
}

async function nativeChild(mode) {
  // Import the actual manager and SDK so this also exercises the production shell.
  const manager = await jiti.import("./terminal-manager.ts");
  const errors = [];
  let record;
  let pid = 0;
  const capturePid = () => {
    pid ||= record?.pty.pid || record?.pty._agent?.innerPid || 0;
    return pid;
  };
  const recover = (error) => {
    errors.push(String(error?.stack ?? error));
    capturePid();
    // A failing regression must still clean up its own native shell.
    try { record?.pty.kill(); } catch { /* already closed */ }
  };
  process.on("uncaughtException", recover);
  process.on("unhandledRejection", recover);
  let subscription;
  try {
    const id = manager.createTerminal(process.cwd(), 80, 24);
    record = globalThis.__piWebTerminals.get(id);
    const events = [];
    subscription = manager.subscribeTerminal(id, (event) => events.push(event));
    if (mode.startsWith("immediate")) {
      assert.equal(record.pty._isReady, false, "close must precede node-pty's deferred startup");
    } else {
      await waitUntil(() => record.pty._isReady && capturePid() > 0, "native PTY did not become ready");
    }
    assert.equal(manager.killTerminal(id, mode.endsWith("force")), true);
    assert.equal(manager.hasTerminal(id), false);
    assert.equal(record.listeners.size, 0);
    assert.deepEqual(events.filter((event) => event.type === "closed"), [{ type: "closed" }]);
    subscription.unsubscribe();
    await waitUntil(() => capturePid() > 0 && record.exited && pidGone(pid), "native shell did not exit and disappear");
    assert.equal(record.cleanupTimer, null, "exit clears the old lease");
    assert.equal(record.cleanupAt, null);
    assert.equal(globalThis.__piWebTerminals.size, 0);
    assert.equal(manager.killTerminal(id, true), false);
    assert.deepEqual(errors, [], "asynchronous native cleanup errors");
    console.log(JSON.stringify({ mode, pid, pidGone: true, exited: record.exited }));
  } catch (error) {
    recover(error);
    await waitUntil(() => capturePid() > 0 && pidGone(pid), "failed regression left its shell running");
    console.error(errors.join("\n"));
    console.log(JSON.stringify({ mode, pid, pidGone: true, errors }));
    process.exitCode = 1;
  } finally {
    subscription?.unsubscribe();
    // Leave error listeners installed through child shutdown to catch late callbacks.
  }
}

if (process.argv[2] === "--native-child") {
  await nativeChild(process.argv[3]);
} else {
  for (const ready of [false, true]) {
    for (const force of [false, true]) {
      test(`Windows ${ready ? "ready" : "deferred"} ${force ? "force" : "normal"} close uses no signal or fallback`, () => {
        const h = fakeManager({ ready });
        const events = [];
        const subscription = h.manager.subscribeTerminal(h.id, (event) => events.push(event.type));
        assert.equal(h.manager.killTerminal(h.id, force), true);
        assert.deepEqual(h.kills, [[]], "kill() must receive zero arguments");
        assert.equal(h.timers.size, 0, "Windows close must not arm a Unix fallback");
        assert.doesNotThrow(() => h.becomeReady());
        assert.deepEqual(events, ["closed"]);
        assert.equal(h.record.listeners.size, 0);
        assert.equal(h.manager.hasTerminal(h.id), false);
        subscription.unsubscribe();
        h.exit();
        assert.deepEqual(events, ["closed"], "late native exit cannot notify cleared stream listeners");
        assert.equal(h.record.exited, true);
        assert.equal(h.record.cleanupTimer, null);
        assert.equal(h.record.cleanupAt, null);
        assert.equal(h.timers.size, 0, "no Unix fallback or rearmed lease after late exit");
        assert.equal(h.manager.killTerminal(h.id, force), false);
        assert.equal(h.kills.length, 1);
      });
    }
  }

  for (const detached of [false, true]) {
    test(`Windows ${detached ? "disconnected" : "unclaimed"} lease cleanup closes a deferred PTY safely`, async () => {
      const h = fakeManager({ ready: false });
      if (detached) h.manager.subscribeTerminal(h.id, () => {}).unsubscribe();
      assert.equal(h.timers.size, 1);
      h.fire([...h.timers][0]);
      await settle(); // Let the asynchronous foreground check finish.
      assert.deepEqual(h.kills, [[]]);
      h.becomeReady();
      h.exit();
      assert.equal(h.manager.hasTerminal(h.id), false);
      assert.equal(h.timers.size, 0);
      assert.equal(h.record.listeners.size, 0);
    });
  }

  test("Windows process exit handler force-closes registered terminals without signals", () => {
    const h = fakeManager({ ready: false });
    h.handlers.get("exit")();
    assert.deepEqual(h.kills, [[]]);
    h.becomeReady();
    h.exit();
    assert.equal(h.manager.hasTerminal(h.id), false);
    assert.equal(h.timers.size, 0);
  });

  test("Windows closing an already exited shell only removes the record and listeners", () => {
    const h = fakeManager();
    const events = [];
    h.manager.subscribeTerminal(h.id, (event) => events.push(event.type));
    h.exit();
    h.manager.killTerminal(h.id, true);
    assert.deepEqual(h.kills, []);
    assert.deepEqual(events, ["exit", "closed"]);
    assert.equal(h.record.listeners.size, 0);
    assert.equal(h.manager.hasTerminal(h.id), false);
    assert.equal(h.timers.size, 0);
  });

  test("existing Unix close keeps its signal and two-second escalation behavior", () => {
    const normal = fakeManager({ platform: "linux" });
    normal.manager.killTerminal(normal.id);
    assert.deepEqual(normal.kills, [[undefined]]);
    const [fallback] = normal.timers;
    assert.equal(fallback.ms, 2000);
    normal.fire(fallback);
    assert.deepEqual(normal.kills, [[undefined], ["SIGKILL"]]);
    const forced = fakeManager({ platform: "linux" });
    forced.manager.killTerminal(forced.id, true);
    assert.deepEqual(forced.kills, [["SIGKILL"]]);
    assert.equal(forced.timers.size, 0);
    const exited = fakeManager({ platform: "linux" });
    exited.manager.killTerminal(exited.id);
    exited.exit();
    assert.equal(exited.timers.size, 0, "exit cancels escalation");
  });

  for (const mode of ["immediate-force", "ready-force", "immediate-normal", "ready-normal"]) {
    test(`Windows native PTY ${mode}: no asynchronous errors and shell PID gone`, {
      skip: process.platform !== "win32", timeout: 40_000,
    }, async (t) => {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--native-child", mode], {
        cwd: fileURLToPath(new URL("../", import.meta.url)),
        windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (data) => { stdout += data; });
      child.stderr.setEncoding("utf8").on("data", (data) => { stderr += data; });
      const { code, signal } = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve({ code, signal }));
      });
      assert.equal(code, 0, `native child failed (${signal}):\n${stdout}\n${stderr}`);
      assert.equal(stderr, "");
      const result = JSON.parse(stdout.trim());
      assert.ok(result.pid > 0, "wait for a real PID rather than asserting during deferred startup");
      assert.equal(result.pidGone, true);
      assert.equal(result.exited, true);
      assert.equal(pidGone(result.pid), true, "parent independently verifies shell cleanup");
      t.diagnostic(`${mode}: native shell PID ${result.pid} gone; child exited cleanly`);
    });
  }
}
