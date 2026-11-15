import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-desktop-notification-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
await writeFile(path.join(agentDir, "pi-web-tray-heartbeat"), new Date().toISOString());

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, POST } = await jiti.import("./route.ts");

test.after(() => rm(agentDir, { recursive: true, force: true }));

function request(host, origin = `http://${host}`) {
  return new Request(`http://${host}/api/desktop-notification?locale=zh-CN`, {
    headers: { Host: host, Origin: origin, "Sec-Fetch-Site": origin === `http://${host}` ? "same-origin" : "cross-site" },
  });
}

function post(body, host = "127.0.0.1:30141", origin = `http://${host}`) {
  return POST(new Request(`http://${host}/api/desktop-notification`, {
    method: "POST",
    headers: {
      Host: host,
      Origin: origin,
      "Sec-Fetch-Site": origin === `http://${host}` ? "same-origin" : "cross-site",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  }));
}

test("reports desktop notification support for the local loopback page", async () => {
  const response = await GET(request("127.0.0.1:30141"));
  const payload = await response.json();
  assert.equal(payload.platform, process.platform);
  assert.equal(payload.nativeDesktop, process.platform === "win32");
  assert.equal(payload.supported, process.platform === "win32");
});

test("queues extension attention as a local bubble and keeps its session link", async () => {
  const response = await post({
    sessionId: "session-attention",
    sessionName: "Waiting session",
    detail: "Extension needs confirmation",
    locale: "zh-CN",
  });
  const payload = await response.json();
  assert.equal(payload.supported, process.platform === "win32");
  assert.equal(payload.queued, process.platform === "win32");
  if (process.platform === "win32") {
    const directory = path.join(agentDir, "pi-web-notifications");
    const [file] = await readdir(directory);
    const notification = JSON.parse(await readFile(path.join(directory, file), "utf8"));
    assert.equal(notification.title, "Waiting session");
    assert.equal(notification.status, "Pi 需要你的操作");
    assert.equal(notification.detail, "Extension needs confirmation");
    assert.equal(notification.url, "http://127.0.0.1:30141/?session=session-attention");
  }
});

test("rejects cross-origin desktop attention requests", async () => {
  const response = await post({ sessionId: "session-1", detail: "Confirm" }, "127.0.0.1:30141", "http://example.com");
  assert.equal(response.status, 403);
});

test("rejects invalid desktop attention payloads", async () => {
  const response = await post({ sessionId: "", detail: "Confirm" });
  assert.equal(response.status, 400);
});

test("does not register desktop notifications for a LAN browser", async () => {
  const response = await GET(request("192.168.1.20:30141"));
  assert.deepEqual(await response.json(), { supported: false, nativeDesktop: false, platform: process.platform });
});

test("rejects cross-origin registration even when the request targets loopback", async () => {
  const response = await GET(request("127.0.0.1:30141", "http://example.com"));
  assert.deepEqual(await response.json(), { supported: false, nativeDesktop: false, platform: process.platform });
});
