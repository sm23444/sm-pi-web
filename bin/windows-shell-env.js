"use strict";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { spawnSync } = require("node:child_process");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { statSync } = require("node:fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { win32 } = require("node:path");

function createWindowsShellEnvironment(env, nodePath = process.execPath, {
  platform = process.platform,
  isFile = (file) => statSync(file).isFile(),
  spawnSync: run = spawnSync,
} = {}) {
  const result = { ...env };
  if (platform !== "win32") return result;

  const value = (name) => env[Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase())];
  const fileExists = (file) => {
    try {
      return isFile(file);
    } catch {
      return false;
    }
  };

  // Match the SDK's known-location precedence before looking for another Git install.
  let bash;
  for (const name of ["ProgramFiles", "ProgramFiles(x86)"]) {
    const directory = value(name);
    if (!directory) continue;
    const candidate = win32.join(directory, "Git", "bin", "bash.exe");
    if (fileExists(candidate)) {
      bash = candidate;
      break;
    }
  }

  if (!bash) {
    try {
      const where = win32.join(value("SystemRoot") || "C:\\Windows", "System32", "where.exe");
      const found = run(where, ["git.exe"], {
        env: result,
        encoding: "utf8",
        timeout: 5000,
        windowsHide: true,
        shell: false,
      });
      if (found.status === 0 && typeof found.stdout === "string") {
        for (const line of found.stdout.split(/\r?\n/)) {
          const git = line.trim();
          if (!win32.isAbsolute(git) || win32.basename(git).toLowerCase() !== "git.exe" || !fileExists(git)) continue;
          const directory = win32.dirname(git);
          const root = /^(cmd|bin)$/i.test(win32.basename(directory)) ? win32.dirname(directory) : directory;
          const candidate = win32.join(root, "bin", "bash.exe");
          if (fileExists(candidate)) {
            bash = candidate;
            break;
          }
        }
      }
    } catch {
      // Git discovery is best-effort; leave the SDK's existing Bash fallback intact.
    }
  }

  const prefix = [win32.dirname(nodePath), ...(bash ? [win32.dirname(bash)] : [])].join(";");
  const pathKeys = Object.keys(env).filter((key) => key.toLowerCase() === "path");
  if (pathKeys.length === 0) result.PATH = prefix;
  // Update every spelling: Windows child-process env handling may select any one of them.
  for (const key of pathKeys) result[key] = `${prefix};${env[key] ?? ""}`;
  return result;
}

module.exports = { createWindowsShellEnvironment };
