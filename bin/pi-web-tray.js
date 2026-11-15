#!/usr/bin/env node
"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- Published bin entries use CommonJS. */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync, spawn } = require("node:child_process");
const { parseArgs } = require("node:util");
const { getAgentDir } = require("./run-records");

const COMMANDS = new Set(["install", "uninstall", "start", "stop", "restart", "status", "open", "help"]);
const HELP = `Usage: pi-web-tray <install|uninstall|start|stop|restart|status|open|help>

install [--root <package-root>] [--node <node.exe>] [--port <1-65535>]
        [--path </browser/path>] [--no-autostart]
  Create Desktop, Start Menu and (by default) one Startup shortcut.
  Save configuration only; do not start the tray/server or build the app.
start    Start the hidden tray/server without opening a browser.
open     Start/reuse the tray/server and open the configured browser path.
stop     Stop only this tray's owned server tree; keep the tray running.
restart  Restart only an owned server, or start if the port is free.
status   Show tray, owned server, listener, and login autostart status.
uninstall Remove these shortcuts and exit the tray; stop only its owned server.
help     Show this help.

Exit in the tray stops its owned server and closes the tray.
An external listener is reused and is never stopped or restarted.
No build, native wrapper executable, scheduled task, or system service is created.
`;

function parseCommandLine(args) {
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: {
    root: { type: "string" }, node: { type: "string" }, port: { type: "string" },
    path: { type: "string" }, "no-autostart": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) return { command: "help", values: {} };
  const command = positionals[0] ?? "help";
  if (positionals.length > 1 || !COMMANDS.has(command)) throw new Error("Use pi-web-tray help for available commands.");
  if (command !== "install" && Object.keys(values).length) throw new Error("Configuration options are accepted only by install.");
  return { command, values };
}

function validateConfig(config, { exists = (file) => fs.statSync(file).isFile(), paths = path.win32 } = {}) {
  const keys = ["version", "packageRoot", "nodePath", "port", "browserPath"];
  if (!config || Object.keys(config).some((key) => !keys.includes(key)) || config.version !== 1) {
    throw new Error("Unsupported tray configuration; only version, packageRoot, nodePath, port and browserPath are allowed.");
  }
  for (const key of ["packageRoot", "nodePath"]) {
    if (typeof config[key] !== "string" || !/^[a-z]:[\\/]/i.test(config[key]) || /[\x00-\x1f"<>|*?]/.test(config[key]) || config[key].slice(2).includes(":")) {
      throw new Error(`${key} must be an absolute local Windows path without quotes or control characters.`);
    }
  }
  if (paths.basename(config.nodePath).toLowerCase() !== "node.exe") throw new Error("nodePath must point to node.exe.");
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error("Port must be an integer between 1 and 65535.");
  if (typeof config.browserPath !== "string" || !config.browserPath.startsWith("/") || config.browserPath.startsWith("//") || /[\\\x00-\x20"?#]/.test(config.browserPath)) {
    throw new Error("Browser path must be a local URL pathname beginning with /, without query, fragment, spaces or backslashes.");
  }
  const url = new URL(config.browserPath, `http://127.0.0.1:${config.port}`);
  if (url.origin !== new URL(`http://127.0.0.1:${config.port}`).origin || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(config.browserPath)) throw new Error("Invalid local browser path.");
  for (const file of [config.nodePath, paths.join(config.packageRoot, "package.json"), paths.join(config.packageRoot, "bin", "pi-web.js"), paths.join(config.packageRoot, ".next", "BUILD_ID")]) {
    let found = false;
    try { found = exists(file); } catch { /* Report the required path, never file contents. */ }
    if (!found) throw new Error(`Required file missing: ${file}. Install dependencies and build production artifacts separately.`);
  }
  return config;
}

function createConfig(values, { root = path.resolve(__dirname, ".."), node = process.execPath } = {}) {
  if (values.port !== undefined && !/^\d+$/.test(values.port)) throw new Error("Port must be an integer between 1 and 65535.");
  return { version: 1, packageRoot: path.win32.normalize(values.root ?? root), nodePath: path.win32.normalize(values.node ?? node),
    port: Number(values.port ?? 30141), browserPath: values.path ?? "/" };
}

function buildPowerShellArgs(command, configPath, config, noAutostart = false) {
  const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File",
    path.join(__dirname, "..", "scripts", "windows", "pi-web-tray.ps1"), "-Action", command, "-ConfigPath", configPath];
  if (config) args.push("-InstallConfig", Buffer.from(JSON.stringify(config), "utf8").toString("base64"));
  if (noAutostart) args.push("-NoAutostart");
  return args;
}

function main(args = process.argv.slice(2), { platform = process.platform, run = spawnSync, launch = spawn } = {}) {
  const { command, values } = parseCommandLine(args);
  if (command === "help") { console.log(HELP); return 0; }
  if (platform !== "win32") throw new Error("pi-web-tray requires Windows 10 and Windows PowerShell 5.1.");
  const configPath = path.resolve(getAgentDir(), "pi-web-tray.json");
  if (/[\x00-\x1f"%]/.test(configPath) || __dirname.includes("%")) throw new Error("Agent/script directory must not contain quotes, control characters or percent signs.");
  const windowsRoot = process.env.SystemRoot || "C:\\Windows";
  if (command === "start" || command === "open") {
    validateConfig(JSON.parse(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "")));
    const child = launch(path.join(windowsRoot, "System32", "wscript.exe"), [
      path.join(__dirname, "..", "scripts", "windows", "pi-web-tray.vbs"), configPath, command === "open" ? "open" : "start",
    ], { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
    child.unref();
    console.log("Tray launch requested; use status or the tray menu to check startup.");
    return 0;
  }
  const config = command === "install" ? validateConfig(createConfig(values)) : undefined;
  const result = run(path.join(windowsRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    buildPowerShellArgs(command, configPath, config, values["no-autostart"]), { stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

// Internal launch bridge: the server inherits real file handles and survives the
// short-lived control process. PowerShell never pumps redirected output streams.
function spawnLoggedLauncher(config, agentDir, { launch = spawn, open = fs.openSync, close = fs.closeSync } = {}) {
  const stdout = open(path.join(agentDir, "pi-web-tray.stdout.log"), "w");
  let stderr;
  try {
    stderr = open(path.join(agentDir, "pi-web-tray.stderr.log"), "w");
    const child = launch(config.nodePath, [path.join(config.packageRoot, "bin", "pi-web.js"),
      "--no-open", "--port", String(config.port), "--hostname", "127.0.0.1"], {
      cwd: config.packageRoot, detached: true, windowsHide: true, stdio: ["ignore", stdout, stderr],
    });
    child.unref();
    return new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", () => resolve(child.pid));
    });
  } finally {
    close(stdout);
    if (stderr !== undefined) close(stderr);
  }
}

module.exports = { parseCommandLine, createConfig, validateConfig, buildPowerShellArgs, spawnLoggedLauncher, main };
if (require.main === module) {
  if (process.argv[2] === "--spawn-owned" && process.argv.length === 4 && process.platform === "win32") {
    // Private PS bridge, not an additional user command. Public start/open use VBS.
    Promise.resolve().then(() => {
      const file = path.resolve(process.argv[3]);
      const config = validateConfig(JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")));
      return spawnLoggedLauncher(config, path.dirname(file));
    }).then((pid) => console.log(pid), (error) => { console.error(error.message); process.exitCode = 1; });
  } else {
    try { process.exitCode = main(); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
