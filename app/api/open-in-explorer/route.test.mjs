import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-open-in-explorer-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, POST, PUT } = await jiti.import("./route.ts");

test.after(() => rm(agentDir, { recursive: true, force: true }));

function open(cwd, host = "localhost:30141") {
  return POST(new Request("http://localhost/api/open-in-explorer", {
    method: "POST",
    headers: { "Content-Type": "application/json", Host: host },
    body: JSON.stringify({ cwd }),
  }));
}

function request(method, body, host = "localhost:30141") {
  return new Request("http://localhost/api/open-in-explorer?settings=1", {
    method,
    headers: { "Content-Type": "application/json", Host: host },
    body: JSON.stringify(body),
  });
}

test("rejects a path outside the allowed roots before looking at it", async (t) => {
  const outside = await mkdtemp(path.join(os.tmpdir(), "pi-web-open-in-explorer-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));

  // Existing and missing paths answer the same, so the route is no existence oracle.
  for (const cwd of [outside, path.join(outside, "missing")]) {
    const response = await open(cwd);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "access-denied" });
  }
  for (const reveal of [outside, path.join(outside, "missing.txt")]) {
    const response = await POST(request("POST", { reveal }));
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "access-denied" });
  }
});

test("refuses requests that are not addressed to this machine", async () => {
  const response = await open(os.tmpdir(), "192.168.1.20:30141");
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "remote" });
});

test("only local settings can opt in to selecting a file referenced by the requesting chat", async (t) => {
  const sessionId = "12345678-1234-1234-1234-123456789abc";
  const sessions = path.join(agentDir, "sessions", "--workspace--");
  const file = path.join(agentDir, "example config.json");
  const other = path.join(agentDir, "other.json");
  const timestamp = new Date().toISOString();
  await mkdir(sessions, { recursive: true });
  await writeFile(file, "{}");
  await writeFile(other, "{}");
  await writeFile(path.join(sessions, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`), [
    { type: "session", version: 3, id: sessionId, timestamp, cwd: sessions },
    { type: "message", id: "abc", parentId: null, timestamp, message: { role: "user", content: `[file](${file.replaceAll("\\", "/")}) and ${agentDir}` } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");

  const spawn = t.mock.method(childProcess, "spawn", () => {
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { spawn.mock.restore(); syncBuiltinESMExports(); });

  const setting = async () => (await (await GET(request("GET"))).json()).revealSessionFiles;
  const save = (revealSessionFiles, host) => PUT(request("PUT", { revealSessionFiles }, host));
  const reveal = (target, id) => POST(request("POST", { reveal: target, sessionId: id }));
  assert.equal(await setting(), false);
  assert.equal((await save(true, "192.168.1.20")).status, 403);
  assert.equal((await save("true")).status, 400);
  assert.equal((await reveal(file, sessionId)).status, 403);
  assert.equal((await save(true)).status, 200);
  assert.equal(await setting(), true);
  assert.equal((await reveal(file)).status, 403);
  assert.equal((await reveal(file, "00000000-0000-0000-0000-000000000000")).status, 403);
  assert.equal((await reveal(other, sessionId)).status, 403);
  assert.equal((await reveal(agentDir, sessionId)).status, 403);
  assert.equal((await POST(request("POST", { cwd: agentDir, sessionId }))).status, 403);
  assert.equal(spawn.mock.callCount(), 0);
  assert.equal((await reveal(file, sessionId)).status, 200);
  assert.equal(spawn.mock.callCount(), 1);
  assert.equal((await save(false)).status, 200);
  assert.equal(await setting(), false);
  assert.equal((await reveal(file, sessionId)).status, 403);
});
