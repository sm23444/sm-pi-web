import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const require = createRequire(import.meta.url);
const { createWindowsShellEnvironment } = require("../bin/windows-shell-env.js");
const nodePath = "D:\\Program Files\\nodejs\\node.exe";
const nodeDir = win32.dirname(nodePath);
const gitRoot = "D:\\Program Files\\Git";
const gitExe = `${gitRoot}\\cmd\\git.exe`;
const bashExe = `${gitRoot}\\bin\\bash.exe`;
const gitBin = win32.dirname(bashExe);
const prefix = `${nodeDir};${gitBin}`;
const noRun = () => assert.fail("must not run a discovery command");

function windows(files = [], stdout = "", overrides = {}) {
  return {
    platform: "win32",
    isFile: (file) => files.includes(file),
    spawnSync: () => ({ status: 0, stdout }),
    ...overrides,
  };
}

test("Linux and macOS return distinct unchanged copies without filesystem or process probes", () => {
  const env = Object.freeze({ Path: "original;;", PATH: "another", ProgramFiles: "C:\\Program Files", KEEP: "value" });
  for (const platform of ["linux", "darwin"]) {
    const actual = createWindowsShellEnvironment(env, nodePath, { platform, isFile: noRun, spawnSync: noRun });
    assert.notEqual(actual, env);
    assert.deepEqual(actual, env);
  }
});

test("ProgramFiles Git wins over x86 and PATH installs, as in the SDK", () => {
  const env = Object.freeze({ ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "E:\\Program Files (x86)", Path: "C:\\Windows\\System32" });
  const standard = "C:\\Program Files\\Git\\bin\\bash.exe";
  const checked = [];
  const actual = createWindowsShellEnvironment(env, nodePath, windows([], "", {
    isFile: (file) => { checked.push(file); return file === standard; },
    spawnSync: noRun,
  }));
  assert.deepEqual(checked, [standard]);
  assert.deepEqual(actual, { ...env, Path: `${nodeDir};C:\\Program Files\\Git\\bin;${env.Path}` });
});

test("x86 standard Git is checked before where.exe and keeps ProgramFiles unchanged", () => {
  const env = Object.freeze({ ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "E:\\Program Files (x86)", PATH: "old" });
  const standard = "E:\\Program Files (x86)\\Git\\bin\\bash.exe";
  const actual = createWindowsShellEnvironment(env, nodePath, windows([standard], "", { spawnSync: noRun }));
  assert.deepEqual(actual, { ...env, PATH: `${nodeDir};E:\\Program Files (x86)\\Git\\bin;old` });
});

test("D-drive Git is discovered through where.exe git.exe, ahead of WSL Bash", () => {
  const env = Object.freeze({ ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\WINDOWS", Path: "C:\\WINDOWS\\System32;D:\\Program Files\\Git\\cmd" });
  let calls = 0;
  const actual = createWindowsShellEnvironment(env, nodePath, windows([gitExe, bashExe], "", {
    spawnSync: (command, args, options) => {
      calls++;
      assert.equal(command, "C:\\WINDOWS\\System32\\where.exe");
      assert.deepEqual(args, ["git.exe"]);
      assert.deepEqual(options, { env, encoding: "utf8", timeout: 5000, windowsHide: true, shell: false });
      return { status: 0, stdout: `${gitExe}\r\n` };
    },
  }));
  assert.equal(calls, 1);
  assert.deepEqual(actual, { ...env, Path: `${prefix};${env.Path}` });
});

test("portable Git cmd, bin, or root git.exe paths locate the sibling bin Bash", () => {
  const root = "E:\\Portable tools & apps\\PortableGit";
  const bash = `${root}\\bin\\bash.exe`;
  for (const git of [`${root}\\cmd\\git.exe`, `${root}\\bin\\git.exe`, `${root}\\git.exe`]) {
    const env = { PATH: "original" };
    const actual = createWindowsShellEnvironment(env, nodePath, windows([git, bash], `${git}\n`));
    assert.equal(actual.PATH, `${nodeDir};${root}\\bin;original`);
  }
});

test("all where.exe matches are tried, skipping invalid Git paths and installs without Bash", () => {
  const first = "C:\\GitWithoutBash\\cmd\\git.exe";
  const output = `\r\nrelative\\git.exe\r\nC:\\fake\\other.exe\r\nC:\\missing\\git.exe\r\n${first}\r\n${gitExe}\r\n`;
  const actual = createWindowsShellEnvironment({ PATH: "old" }, nodePath, windows([first, gitExe, bashExe], output));
  assert.equal(actual.PATH, `${prefix};old`);
});

test("env lookup is case-insensitive without adding or renaming keys", () => {
  const env = Object.freeze({ programfiles: "D:\\Program Files", pAtH: "old", KEEP: "yes" });
  const actual = createWindowsShellEnvironment(env, nodePath, windows([bashExe], "", { spawnSync: noRun }));
  assert.deepEqual(actual, { ...env, pAtH: `${prefix};old` });
});

test("every Path key spelling and its original entries survive, including duplicates and empty entries", () => {
  const env = Object.freeze({
    ProgramFiles: "D:\\Program Files",
    Path: `;${nodeDir};;${gitBin};C:\\keep;C:\\keep;`,
    PATH: '"E:\\has spaces";;E:\\other;',
    pAtH: "",
    PATHEXT: ".EXE;.CMD",
    PI_WEB_PASSWORD: "untouched",
    SHELL: "existing shell",
  });
  const before = { ...env };
  const actual = createWindowsShellEnvironment(env, nodePath, windows([bashExe], "", { spawnSync: noRun }));
  assert.notEqual(actual, env);
  assert.deepEqual(Object.keys(actual), Object.keys(env));
  assert.deepEqual(actual, { ...env, Path: `${prefix};${env.Path}`, PATH: `${prefix};${env.PATH}`, pAtH: `${prefix};` });
  assert.deepEqual(env, before);
});

test("absent PATH gets a PATH key, while present empty PATH keeps its empty entry", () => {
  const options = windows([bashExe], gitExe, { isFile: (file) => [gitExe, bashExe].includes(file) });
  assert.deepEqual(createWindowsShellEnvironment({ KEEP: "yes" }, nodePath, options), { KEEP: "yes", PATH: prefix });
  assert.deepEqual(createWindowsShellEnvironment({ Path: "" }, nodePath, options), { Path: `${prefix};` });
});

test("missing Git Bash leaves existing Bash search entries intact but still exposes exact Node", () => {
  const env = Object.freeze({ ProgramFiles: "C:\\Program Files", Path: "C:\\Windows\\System32;;E:\\tools;", KEEP: "value" });
  const actual = createWindowsShellEnvironment(env, nodePath, windows([gitExe], gitExe));
  assert.deepEqual(actual, { ...env, Path: `${nodeDir};${env.Path}` });
});

test("lookup errors, timeouts, and unsuccessful or malformed output never prevent Node PATH setup", () => {
  const env = Object.freeze({ PATH: "old" });
  for (const result of [
    { status: 1, stdout: gitExe },
    { status: null, error: new Error("timeout") },
    { status: 0, stdout: null },
    { status: 0, stdout: Buffer.from(gitExe) },
    { status: 0, stdout: "" },
    undefined,
  ]) {
    const actual = createWindowsShellEnvironment(env, nodePath, windows([gitExe, bashExe], "", { spawnSync: () => result }));
    assert.deepEqual(actual, { PATH: `${nodeDir};old` });
  }
  const actual = createWindowsShellEnvironment(env, nodePath, windows([], "", { spawnSync: () => { throw new Error("cannot spawn"); } }));
  assert.deepEqual(actual, { PATH: `${nodeDir};old` });
});

test("inaccessible candidate files are ignored and later installed Git matches can still work", () => {
  const env = { ProgramFiles: "C:\\Program Files", PATH: "old" };
  const actual = createWindowsShellEnvironment(env, nodePath, windows([], gitExe, {
    isFile: (file) => {
      if ([gitExe, bashExe].includes(file)) return true;
      throw new Error("access denied");
    },
  }));
  assert.equal(actual.PATH, `${prefix};old`);
  assert.deepEqual(createWindowsShellEnvironment(env, nodePath, windows([], gitExe, {
    isFile: () => { throw new Error("access denied"); },
  })), { ...env, PATH: `${nodeDir};old` });
});

test("omitted nodePath uses the current executable's exact directory", () => {
  const actual = createWindowsShellEnvironment({}, undefined, windows());
  assert.deepEqual(actual, { PATH: win32.dirname(process.execPath) });
});

test("Windows SDK selects installed Git Bash and resolves !node in a one-off process", { skip: process.platform !== "win32" }, () => {
  const before = { ...process.env };
  const env = createWindowsShellEnvironment(process.env);
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path");
  const [actualNodeDir, actualGitBin] = env[pathKey].split(";");
  assert.equal(actualNodeDir, win32.dirname(process.execPath));
  const expectedBash = win32.join(actualGitBin, "bash.exe");
  const value = randomUUID();
  const script = `
    import { win32 } from 'node:path';
    const sdk = import.meta.resolve('@earendil-works/pi-coding-agent');
    const { getShellConfig } = await import(new URL('./utils/shell.js', sdk));
    const { resolveConfigValueOrThrow } = await import(new URL('./core/resolve-config-value.js', sdk));
    const config = getShellConfig();
    const resolved = resolveConfigValueOrThrow(
      '!node -p "JSON.stringify({value:process.env.PI_WEB_SHELL_ENV_TEST_VALUE,node:process.execPath})"',
      'MCP env probe'
    );
    const bashVersion = resolveConfigValueOrThrow('!printf "%s" "$BASH_VERSION"', 'Bash probe');
    console.log(JSON.stringify({ config, resolved: JSON.parse(resolved), bashVersion, node: win32.normalize(process.execPath) }));
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...env, PI_WEB_SHELL_ENV_TEST_VALUE: value },
    encoding: "utf8",
    timeout: 30000,
    windowsHide: true,
    shell: false,
  });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const probe = JSON.parse(child.stdout.trim());
  assert.equal(win32.normalize(probe.config.shell).toLowerCase(), expectedBash.toLowerCase());
  assert.equal(probe.config.commandTransport, "env");
  assert.equal(probe.config.args.length, 2);
  assert.equal(probe.config.args[0], "-c");
  assert.match(probe.config.args[1], /\bPI_BASH_COMMAND\b/);
  assert.match(probe.bashVersion, /^\d+\.\d+/);
  assert.equal(probe.resolved.value, value);
  assert.equal(win32.normalize(probe.resolved.node).toLowerCase(), probe.node.toLowerCase());
  assert.deepEqual({ ...process.env }, before, "the parent environment must not change");
});
