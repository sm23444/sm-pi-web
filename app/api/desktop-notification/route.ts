import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  registerDesktopNotifications,
  showDesktopAttentionNotification,
} from "@/lib/windows-desktop-notification";
import { isLoopbackHost } from "@/lib/open-in-file-manager";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const host = request.headers.get("host");
  const allowed = isApiRequestAllowed(request);
  const nativeDesktop = allowed && process.platform === "win32" && isLoopbackHost(host);
  const supported = nativeDesktop && registerDesktopNotifications(
    new URL(request.url).origin,
    host,
    new URL(request.url).searchParams.get("locale") ?? "en",
  );
  return NextResponse.json({ supported, nativeDesktop, platform: process.platform });
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "request-denied" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "content-type" }, { status: 415 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid-request" }, { status: 400 });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: "invalid-request" }, { status: 400 });
  }

  const value = body as { sessionId?: unknown; sessionName?: unknown; detail?: unknown; locale?: unknown };
  if (typeof value.sessionId !== "string" || !value.sessionId.trim() || value.sessionId.length > 256
      || (value.sessionName !== undefined && (typeof value.sessionName !== "string" || value.sessionName.length > 500))
      || typeof value.detail !== "string" || !value.detail.trim() || value.detail.length > 1000
      || (value.locale !== undefined && typeof value.locale !== "string")) {
    return NextResponse.json({ error: "invalid-request" }, { status: 400 });
  }

  if (!registerDesktopNotifications(
    new URL(request.url).origin,
    request.headers.get("host"),
    typeof value.locale === "string" ? value.locale : "en",
  )) {
    return NextResponse.json({ queued: false, supported: false }, { status: 503 });
  }

  const queued = await showDesktopAttentionNotification(
    value.sessionId,
    typeof value.sessionName === "string" ? value.sessionName : undefined,
    value.detail,
  );
  return NextResponse.json({ queued, supported: true }, { status: queued ? 200 : 503 });
}
