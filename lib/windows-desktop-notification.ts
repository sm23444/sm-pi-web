import { randomUUID } from "node:crypto";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { enLocale } from "./i18n/messages/en";
import { zhCNLocale } from "./i18n/messages/zh-CN";
import { zhTWLocale } from "./i18n/messages/zh-TW";
import { getAgentDir } from "./session-reader";
import { isLoopbackHost } from "./open-in-file-manager";

export type DesktopNotificationLocale = "en" | "zh-CN" | "zh-TW";

interface DesktopNotificationRegistration {
  origin: string;
  locale: DesktopNotificationLocale;
}

interface DesktopNotificationPayload {
  title: string;
  sessionId: string;
  status: string;
  detail: string;
  view: string;
  later: string;
  now: string;
  url: string;
}

declare global {
  var __piWebDesktopNotificationRegistration: DesktopNotificationRegistration | undefined;
}

function agentDirectory(): string {
  return getAgentDir();
}

function trayIsReady(): boolean {
  try {
    return Date.now() - statSync(join(agentDirectory(), "pi-web-tray-heartbeat")).mtimeMs < 10_000;
  } catch {
    return false;
  }
}

export function registerDesktopNotifications(origin: string, host: string | null, locale: string): boolean {
  if (process.platform !== "win32" || !isLoopbackHost(host) || !trayIsReady()) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" || !isLoopbackHost(parsed.host)) return false;
  globalThis.__piWebDesktopNotificationRegistration = {
    origin: parsed.origin,
    locale: locale === "zh-CN" || locale === "zh-TW" ? locale : "en",
  };
  return true;
}

function queueDesktopNotification(
  sessionId: string,
  sessionName: string | undefined,
  kind: "complete" | "attention",
  attentionDetail?: string,
): Promise<boolean> {
  const registration = globalThis.__piWebDesktopNotificationRegistration;
  if (process.platform !== "win32" || !registration || !trayIsReady()) return Promise.resolve(false);

  const messages = registration.locale === "zh-CN"
    ? zhCNLocale.messages
    : registration.locale === "zh-TW" ? zhTWLocale.messages : enLocale.messages;
  const message = (key: string, fallback: string) => messages[key] ?? fallback;
  const url = new URL("/", registration.origin);
  url.searchParams.set("session", sessionId);
  const payload: DesktopNotificationPayload = {
    title: (sessionName || "Pi Web").slice(0, 500),
    sessionId,
    status: kind === "complete"
      ? message("i18n.taskFinished", "Task finished.")
      : message("i18n.attentionNeeded", "Pi needs your attention"),
    detail: kind === "attention"
      ? (attentionDetail || message("i18n.extensionInputNeeded", "An extension is waiting for your input.")).slice(0, 500)
      : message("desktopNotification.detail", "This run has completed"),
    view: message("desktopNotification.viewSession", "View session"),
    later: message("desktopNotification.later", "Later"),
    now: message("desktopNotification.now", "now"),
    url: url.href,
  };

  try {
    const directory = join(agentDirectory(), "pi-web-notifications");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${Date.now()}-${randomUUID()}.json`), JSON.stringify(payload), {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    return Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}

export function showDesktopNotification(sessionId: string, sessionName?: string): Promise<boolean> {
  return queueDesktopNotification(sessionId, sessionName, "complete");
}

export function showDesktopAttentionNotification(
  sessionId: string,
  sessionName: string | undefined,
  detail: string,
): Promise<boolean> {
  return queueDesktopNotification(sessionId, sessionName, "attention", detail);
}
