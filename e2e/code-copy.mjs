import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

/** Real browser clipboard checks, with a separate fixture session and no prompt/model request. */
export async function checkCodeCopy(page, expected) {
  const block = page.locator(".markdown-code-block").first();
  await block.waitFor();
  const footer = block.locator(".markdown-code-footer button");
  assert.equal(await block.locator("button").count(), 1);
  assert.equal(await block.locator(".markdown-code-header button").count(), 0);
  await footer.scrollIntoViewIfNeeded();
  await footer.click();
  assert.equal(await page.evaluate(() => globalThis.__copiedCode), expected);
  assert.equal(await page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, "\n")), expected);
  assert.equal(await footer.innerText(), "Copied");
  assert.ok(await block.locator(".markdown-code-line").count() > 30);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const artifacts = resolve(process.env.PI_WEB_E2E_ARTIFACTS ?? join(tmpdir(), "sm-pi-web-copy-verification"));
  const agentDir = join(artifacts, "agent");
  const project = join(artifacts, "project");
  const sessions = join(agentDir, "sessions", "fixture");
  for (const dir of [sessions, project]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [], defaultTools: [] }));
  const code = "    preserved indentation\n\n" + Array.from({ length: 40 }, (_, i) => `line ${i}: ${"long-unbroken-source".repeat(i % 7 === 0 ? 24 : 1)}`).join("\n") + "\nlast line";
  const timestamp = "2026-11-04T00:00:00.000Z";
  const id = "00000000-0000-4000-8000-000000001548";
  const entries = [
    { type: "session", version: 3, id, timestamp, cwd: project },
    { type: "message", id: "prompt", parentId: null, timestamp, message: { role: "user", content: [{ type: "text", text: "Copy only this code block" }], timestamp: 1000 } },
    { type: "message", id: "answer", parentId: "prompt", timestamp, message: { role: "assistant", content: [{ type: "text", text: "Explanation outside the fence must not be copied.\n\n```text\n" + code + "\n```\n\nAfter the fence." }], provider: "fixture", model: "fixture", timestamp: 2000, durationMs: 1000, stopReason: "stop", usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
  ];
  writeFileSync(join(sessions, `2026-11-04T00-00-00-000Z_${id}.jsonl`), entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  const server = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: root, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_WEB_PASSWORD: "", PI_WEB_SKIP_VERSION_CHECK: "1", NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let log = ""; server.stdout.on("data", (data) => { log += data; }); server.stderr.on("data", (data) => { log += data; });
  const exited = once(server, "exit");
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 30; i++) {
      assert.equal(server.exitCode, null, log);
      const r = await fetch(`http://127.0.0.1:${port}/api/sessions`, { signal: AbortSignal.timeout(1500) }).catch(() => null);
      if (r?.ok) { ready = true; break; }
      await delay(500);
    }
    assert.ok(ready, log);
    browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
    const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = (text) => {
        globalThis.__copiedCode = text;
        return writeText(text);
      };
    });
    const errors = []; page.on("pageerror", (error) => errors.push(error.message));
    // The view requires no agent runtime. Refuse prompt dispatch if a regression attempts one.
    const prompts = [];
    await page.route("**/api/agent/**", async (route) => {
      const request = route.request();
      const type = request.method() === "POST" ? request.postDataJSON()?.type : null;
      if (type === "prompt" || type === "ensure_session") { prompts.push(request.url()); await route.abort(); }
      else await route.continue();
    });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`http://127.0.0.1:${port}/?session=${id}`, { waitUntil: "domcontentloaded" });
      await checkCodeCopy(page, code);
      await page.screenshot({ path: join(artifacts, `code-copy-${width}.png`), fullPage: false });
      console.log(`PASS: bottom-only code-block copy preserves the original source at ${width}px`);
    }
    assert.deepEqual(prompts, [], "Viewing/copying must not dispatch a model prompt");
    assert.deepEqual(errors, [], "Browser script errors");
  } finally {
    await browser?.close();
    server.kill("SIGTERM");
    await Promise.race([exited, delay(10000).then(() => { if (server.exitCode === null) server.kill("SIGKILL"); })]);
    writeFileSync(join(artifacts, "copy-server.log"), log);
  }
}
