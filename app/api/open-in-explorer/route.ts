import { stat } from "fs/promises";
import { isAbsolute, resolve } from "path";
import { NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { fileManagerPlatform, isFileManagerSupported, isLoopbackHost, launchFileManager, revealFileInFileManager } from "@/lib/open-in-file-manager";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Whether this request may raise a file-manager window on the server. */
function availabilityFor(request: Request): { supported: boolean; reason: string | null } {
  if (!isLoopbackHost(request.headers.get("host"))) return { supported: false, reason: "remote" };
  if (!isFileManagerSupported(process.platform)) return { supported: false, reason: "unsupported-platform" };
  return { supported: true, reason: null };
}

/** Lets the sidebar pick the button label and disable it when unavailable. */
export async function GET(request: Request) {
  const { supported, reason } = availabilityFor(request);
  // Under WSL this is "win32": Explorer answers, so the button names it.
  return NextResponse.json({ supported, reason, platform: fileManagerPlatform() });
}

/** Opens the session workspace in the OS file manager. */
export async function POST(request: Request) {
  try {
    const { supported, reason } = availabilityFor(request);
    if (!supported) {
      return NextResponse.json({ error: reason }, { status: 403 });
    }

    const body = await request.json() as { cwd?: unknown; path?: unknown };
    const path = typeof body.path === "string" && body.path.trim() ? body.path : null;
    const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd : null;
    if (!path && !cwd) {
      return NextResponse.json({ error: "path-or-cwd-required" }, { status: 400 });
    }
    const target = resolve(path ?? cwd!);
    if (path) {
      if (!isAbsolute(path) || (process.platform === "win32" && (/^[/\\]{2}/.test(path)))) {
        return NextResponse.json({ error: "absolute-local-path-required" }, { status: 400 });
      }
      let info;
      try {
        info = await stat(target);
      } catch {
        return NextResponse.json({ error: "not-found" }, { status: 404 });
      }
      if (!info.isFile()) {
        return NextResponse.json({ error: "not-a-file" }, { status: 400 });
      }
      // This action is an explicit local user click; unlike file preview, it
      // reveals a path without granting Pi Web access to read its contents.
      await revealFileInFileManager(target);
    } else {
      // Authorize before touching the path, so a location outside the allowed
      // roots answers 403 whether or not it exists.
      const roots = await getAllowedFileRoots();
      if (!isExistingFilePathAllowed(target, roots)) {
        return NextResponse.json({ error: "access-denied" }, { status: 403 });
      }
      if (!(await stat(target)).isDirectory()) {
        return NextResponse.json({ error: "not-a-directory" }, { status: 400 });
      }
      await launchFileManager(target);
    }
    return NextResponse.json({ opened: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
