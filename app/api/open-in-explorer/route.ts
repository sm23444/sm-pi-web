import { lstat, stat } from "fs/promises";
import { isAbsolute, resolve } from "path";
import { NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { fileManagerPlatform, isFileManagerSupported, isLoopbackHost, launchFileManager } from "@/lib/open-in-file-manager";
import { errorMessage } from "@/lib/errors";
import { getGlobalSettingsPath, readGlobalSettings, updateGlobalSettings } from "@/lib/global-settings-file";
import { hasParentDirectorySegment, hasWindowsStreamSegment } from "@/lib/path-security";
import { isFilePathReferencedBySession } from "@/lib/session-file-references";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Whether this request may raise a file-manager window on the server. */
function availabilityFor(request: Request): { supported: boolean; reason: string | null } {
  if (!isLoopbackHost(request.headers.get("host"))) return { supported: false, reason: "remote" };
  if (!isFileManagerSupported(process.platform)) return { supported: false, reason: "unsupported-platform" };
  return { supported: true, reason: null };
}

function sessionRevealEnabled() {
  return readGlobalSettings(getGlobalSettingsPath(), (settings) => settings.piWebRevealSessionFiles === true);
}

/** Lets the sidebar pick the button label and disable it when unavailable. */
export async function GET(request: Request) {
  const { supported, reason } = availabilityFor(request);
  // Under WSL this is "win32": Explorer answers, so the button names it.
  const availability = { supported, reason, platform: fileManagerPlatform() };
  if (!supported || !new URL(request.url).searchParams.has("settings")) return NextResponse.json(availability);
  try {
    return NextResponse.json({ ...availability, revealSessionFiles: await sessionRevealEnabled() });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const { supported, reason } = availabilityFor(request);
  if (!supported) return NextResponse.json({ error: reason }, { status: 403 });
  const body = await request.json().catch(() => null);
  const enabled = body?.revealSessionFiles;
  if (typeof enabled !== "boolean") return NextResponse.json({ error: "invalid-setting" }, { status: 400 });
  try {
    await updateGlobalSettings(getGlobalSettingsPath(), (settings) => {
      if (enabled) settings.piWebRevealSessionFiles = true;
      else delete settings.piWebRevealSessionFiles;
    });
    return NextResponse.json({ revealSessionFiles: enabled });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

/**
 * `{ cwd }` opens the session workspace in the OS file manager; `{ reveal }`
 * shows a file or folder selected in its folder (a file row's menu).
 */
export async function POST(request: Request) {
  try {
    const { supported, reason } = availabilityFor(request);
    if (!supported) {
      return NextResponse.json({ error: reason }, { status: 403 });
    }

    const body = await request.json() as { cwd?: unknown; reveal?: unknown; sessionId?: unknown };
    const reveal = typeof body.reveal === "string" && body.reveal.trim() !== "";
    const requested = reveal ? body.reveal : body.cwd;
    if (typeof requested !== "string" || !requested.trim()) {
      return NextResponse.json({ error: "cwd-required" }, { status: 400 });
    }
    const denied = () => NextResponse.json({ error: "access-denied" }, { status: 403 });
    if (hasParentDirectorySegment(requested) || hasWindowsStreamSegment(requested)) return denied();
    const target = resolve(requested);
    const roots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(target, roots)) {
      // A chat reference can select one local file, never open a directory or add a root.
      if (!reveal || typeof body.sessionId !== "string" || !isAbsolute(requested)
        || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(requested))
        || !await sessionRevealEnabled()
        || !await isFilePathReferencedBySession(target, body.sessionId)) return denied();
      const file = await lstat(target).catch(() => null);
      if (!file?.isFile()) return denied();
    } else if (!reveal && !(await stat(target)).isDirectory()) {
      return NextResponse.json({ error: "not-a-directory" }, { status: 400 });
    }

    await launchFileManager(target, process.platform, process.env, reveal);
    return NextResponse.json({ opened: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
