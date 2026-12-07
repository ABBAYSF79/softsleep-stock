import { describe, expect, it } from "vitest";
import type { AmanaDailyReport } from "@/hooks/useApi";
import { amanaDailyReportCount, buildAmanaDailyReportText } from "@/utils/amanaDailyReport";

const report: AmanaDailyReport = {
  date: "2026-12-07",
  isToday: true,
  generatedAt: "2026-12-07T17:00:00.000Z",
  departed: 12,
  amanaStatusChanges: [
    { code: "SORTI_A_DESTINATION", label: "Envoi sorti à destination", color: "blue", count: 0 },
    { code: "A_RECUPERER", label: "Envoi à récupérer", color: "orange", count: 3 },
    { code: "LIVREE", label: "Livrée", color: "green", count: 8 },
  ],
  ordersDelivered: { count: 5, amount: "6450.00" },
  snapshot: { totalActive: 40, atPostOffice: 6 },
};

describe("buildAmanaDailyReportText", () => {
  it("lists departures, non-zero Amana updates, closed orders and today's snapshot", () => {
    const text = buildAmanaDailyReportText(report);
    expect(text.split("\n")[0]).toBe("*Rapport Amana — lundi 7 décembre 2026*");
    expect(text).toContain("- Commandes envoyées : 12");
    expect(text).toContain("- Envoi à récupérer : 3");
    expect(text).toContain("- Livrée : 8");
    expect(text).not.toContain("Envoi sorti à destination");
    expect(text).toMatch(/- Livrées : 5 \(6\s450 MAD\)/);
    expect(text).toContain("- Colis en cours : 40");
    expect(text).toContain("- À récupérer à la poste : 6");
  });

  it("omits the live snapshot for past days and says when nothing changed", () => {
    const text = buildAmanaDailyReportText({
      ...report,
      isToday: false,
      amanaStatusChanges: report.amanaStatusChanges.map((s) => ({ ...s, count: 0 })),
    });
    expect(text).toContain("- Aucune mise à jour");
    expect(text).not.toContain("Situation actuelle");
  });
});

describe("amanaDailyReportCount", () => {
  it("reads a status count, 0 when missing", () => {
    expect(amanaDailyReportCount(report, "LIVREE")).toBe(8);
    expect(amanaDailyReportCount(report, "REFUSE_PAR_CLIENT")).toBe(0);
  });
});
