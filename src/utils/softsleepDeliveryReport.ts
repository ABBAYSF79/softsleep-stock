import type { SoftSleepDeliveryReport, SoftSleepLivreurReportRow } from "@/hooks/useApi";
import { formatReportDate } from "@/utils/order-utils";

const PERF_LABEL: Record<SoftSleepLivreurReportRow["performance"], string> = {
  excellent: "Excellent",
  good: "Bon",
  average: "Moyen",
  weak: "Faible",
  idle: "Inactif",
};

export function softSleepPerfLabel(p: SoftSleepLivreurReportRow["performance"]): string {
  return PERF_LABEL[p] ?? p;
}

export function buildSoftSleepReportText(report: SoftSleepDeliveryReport): string {
  const sameDay = report.from === report.to;
  const period = sameDay
    ? formatReportDate(`${report.from}T12:00:00Z`)
    : `${formatReportDate(`${report.from}T12:00:00Z`)} → ${formatReportDate(`${report.to}T12:00:00Z`)}`;

  const lines: string[] = [];
  lines.push(`📦 SoftSleep Delivery — Rapport`);
  lines.push(`📅 ${period}${report.isToday ? " (aujourd'hui)" : ""}`);
  lines.push("");
  lines.push("—— Totaux ——");
  lines.push(`Expédié: ${report.totals.expedied}`);
  lines.push(`Livré: ${report.totals.delivered}`);
  lines.push(`Remis pending: ${report.totals.returned}`);
  lines.push(`En route: ${report.totals.inRoute}`);
  lines.push(
    `Taux réussite: ${
      report.totals.successRate == null ? "—" : `${report.totals.successRate}%`
    }`
  );
  lines.push(`CA livré: ${report.totals.amountDelivered} MAD`);
  lines.push("");
  lines.push("—— Par livreur ——");

  const active = report.livreurs.filter(
    (l) => l.expedied + l.delivered + l.returned + l.inRoute > 0
  );
  if (active.length === 0) {
    lines.push("Aucune activité SoftSleep sur la période.");
  } else {
    for (const l of active) {
      const rate = l.successRate == null ? "—" : `${l.successRate}%`;
      lines.push(
        `• ${l.name} [${softSleepPerfLabel(l.performance)}] — Exp ${l.expedied} · Liv ${l.delivered} · Ret ${l.returned} · Route ${l.inRoute} · ${rate} · ${l.amountDelivered} MAD`
      );
    }
  }

  return lines.join("\n");
}
