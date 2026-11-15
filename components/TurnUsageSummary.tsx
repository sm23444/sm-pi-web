"use client";

import { useI18n } from "@/hooks/useI18n";
import { formatNoticeTokens } from "@/lib/transcript-notices";
import { formatTurnDuration } from "@/lib/turn-duration";
import type { TurnUsage } from "@/lib/turn-usage";
import styles from "./TurnUsageSummary.module.css";

export interface TurnUsageSummaryProps {
  usage: TurnUsage;
  /** Required: true for a paged continuation whose earlier turn messages are not loaded. */
  partial: boolean;
  /** From the caller's existing getTurnDurationMs path and saved-anchor / finished-turn guards. */
  durationMs?: number;
}

/** One summary per original turn interval; native transcript notices stay with their messages. */
export function TurnUsageSummary({ usage, partial, durationMs }: TurnUsageSummaryProps) {
  const { locale, t } = useI18n();
  if (usage.assistantCount === 0) return null;

  const unknown = t("turnUsage.unknown");
  const showDuration = !partial && durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0;
  const compact = (value: number | null) => value === null ? unknown : formatNoticeTokens(value);
  const exact = (value: number | null) => value === null ? unknown : new Intl.NumberFormat(locale).format(value);
  const tokens = [
    { key: "input", symbol: "↑", value: usage.input },
    { key: "output", symbol: "↓", value: usage.output },
    { key: "cacheRead", symbol: "R", value: usage.cacheRead },
  ] as const;
  const fields = [...tokens, { key: "cacheWrite", value: usage.cacheWrite }] as const;
  const cost = usage.cost === null ? unknown : new Intl.NumberFormat(locale, {
    style: "currency", currency: "USD", minimumSignificantDigits: 2, maximumSignificantDigits: 6,
  }).format(usage.cost);

  return (
    <details className={styles.root}>
      <summary className={styles.summary}>
        <svg className={styles.chevron} width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="m4 2 4 4-4 4" />
        </svg>
        <span className={styles.label}>{t(partial ? "turnUsage.partialTitle" : "turnUsage.title")}</span>
        {showDuration && <span className={styles.duration}>{t("chat.turnDuration", { time: formatTurnDuration(durationMs) })}</span>}
        {tokens.map(({ key, symbol, value }) => (
          <span key={key} className={styles.metric} title={`${t(`turnUsage.${key}`)}: ${exact(value)}`}>
            <span className={styles.srOnly}>{t(`turnUsage.${key}`)}: </span>
            <span aria-hidden="true">{symbol}</span>{compact(value)}
          </span>
        ))}
      </summary>
      <div className={styles.body}>
        {partial && <p className={styles.note}>{t("turnUsage.partialNote")}</p>}
        <dl className={styles.fields}>
          {fields.map(({ key, value }) => (
            <div className={styles.field} key={key}>
              <dt>{t(`turnUsage.${key}`)}</dt>
              <dd>{exact(value)}</dd>
            </div>
          ))}
          <div className={styles.field}>
            <dt>{t("turnUsage.cost")}</dt>
            <dd>{cost}</dd>
          </div>
        </dl>
        <p className={styles.note}>{t(usage.cost === null ? "turnUsage.unknownCostNote" : "turnUsage.catalogEstimateNote")}</p>
      </div>
    </details>
  );
}
