import { format, parseISO } from "date-fns";
import { fr } from "date-fns/locale";
import type { AmanaDailyReport } from "@/hooks/useApi";

export function formatReportMad(value: string | number): string {
  const n = Number(value);
  return `${(Number.isFinite(n) ? n : 0).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} MAD`;
}

export function amanaDailyReportCount(report: AmanaDailyReport, code: string): number {
  return report.amanaStatusChanges.find((s) => s.code === code)?.count ?? 0;
}

/** WhatsApp-ready end-of-day report (bold titles, one bullet per line). */
export function buildAmanaDailyReportText(report: AmanaDailyReport): string {
  const day = format(parseISO(report.date), "EEEE d MMMM yyyy", { locale: fr });
  const changes = report.amanaStatusChanges.filter((s) => s.count > 0);

  const lines = [
    `*Rapport Amana — ${day}*`,
    "",
    "*Envois*",
    `- Commandes envoyées : ${report.departed}`,
    "",
    "*Mises à jour Amana*",
    ...(changes.length
      ? changes.map((s) => `- ${s.label} : ${s.count}`)
      : ["- Aucune mise à jour"]),
    "",
    "*Commandes clôturées*",
    `- Livrées : ${report.ordersDelivered.count} (${formatReportMad(report.ordersDelivered.amount)})`,
  ];

  if (report.isToday) {
    lines.push(
      "",
      "*Situation actuelle*",
      `- Colis en cours : ${report.snapshot.totalActive}`,
      `- À récupérer à la poste : ${report.snapshot.atPostOffice}`
    );
  }

  return lines.join("\n");
}
