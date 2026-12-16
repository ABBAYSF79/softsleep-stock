import { useEffect, useMemo, useState } from "react";
import { Check, ClipboardList, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  useSoftSleepDeliveryReport,
  type SoftSleepLivreurReportRow,
} from "@/hooks/useApi";
import {
  buildSoftSleepReportText,
  softSleepPerfLabel,
} from "@/utils/softsleepDeliveryReport";
import { toYmd } from "@/utils/order-utils";
import { copyText } from "@/utils/clipboard";
import { cn } from "@/lib/utils";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

type Mode = "today" | "day" | "7" | "14" | "30";

const PERF_STYLE: Record<SoftSleepLivreurReportRow["performance"], string> = {
  excellent: "bg-emerald-100 text-emerald-800 border-emerald-200",
  good: "bg-sky-100 text-sky-800 border-sky-200",
  average: "bg-amber-100 text-amber-900 border-amber-200",
  weak: "bg-red-100 text-red-800 border-red-200",
  idle: "bg-slate-100 text-slate-600 border-slate-200",
};

function Kpi({
  label,
  value,
  hint,
}: {
  label: string;
  value: number | string;
  hint?: string;
}) {
  return (
    <div className="rounded-md border border-l-[3px] border-l-indigo-400 bg-white px-2.5 py-2">
      <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-400">
        {label}
      </p>
      <p className="text-lg font-semibold leading-tight tabular-nums text-slate-900">{value}</p>
      {hint ? <p className="truncate text-[11px] text-slate-500">{hint}</p> : null}
    </div>
  );
}

export function SoftSleepReportDialog({ open, onOpenChange }: Props) {
  const today = toYmd(new Date());
  const [mode, setMode] = useState<Mode>("today");
  const [date, setDate] = useState(today);
  const [justCopied, setJustCopied] = useState(false);

  useEffect(() => {
    if (open) {
      setMode("today");
      setDate(toYmd(new Date()));
      setJustCopied(false);
    }
  }, [open]);

  const queryParams = useMemo(() => {
    if (mode === "today") return { date: today };
    if (mode === "day") return { date };
    if (mode === "7") return { days: 7 };
    if (mode === "14") return { days: 14 };
    return { days: 30 };
  }, [mode, date, today]);

  const { data: report, isLoading, isError } = useSoftSleepDeliveryReport(
    queryParams,
    open
  );
  const text = useMemo(() => (report ? buildSoftSleepReportText(report) : ""), [report]);
  const activeLivreurs =
    report?.livreurs.filter(
      (l) => l.expedied + l.delivered + l.returned + l.inRoute > 0
    ) ?? [];

  const handleCopy = async () => {
    if (!text) return;
    if (await copyText(text)) {
      setJustCopied(true);
      toast.success("Rapport copié — prêt pour WhatsApp");
      setTimeout(() => setJustCopied(false), 2000);
    } else {
      toast.error("Impossible de copier");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(92vh,820px)] w-[calc(100vw-1.25rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]">
        <DialogHeader className="space-y-1 border-b border-slate-100 px-5 pb-3 pt-5 text-left">
          <DialogTitle className="flex items-center gap-2 text-base">
            <ClipboardList className="h-4 w-4 text-indigo-600" />
            Rapport SoftSleep Delivery
          </DialogTitle>
          <DialogDescription className="text-xs">
            Expédié / livré / remis pending par livreur — pour voir qui travaille bien.
          </DialogDescription>

          <div className="flex flex-wrap gap-1.5 pt-2">
            {(
              [
                { id: "today" as const, label: "Aujourd'hui" },
                { id: "day" as const, label: "1 jour" },
                { id: "7" as const, label: "7 jours" },
                { id: "14" as const, label: "14 jours" },
                { id: "30" as const, label: "30 jours" },
              ] as const
            ).map((m) => (
              <Button
                key={m.id}
                type="button"
                size="sm"
                variant={mode === m.id ? "default" : "outline"}
                className={cn(
                  "h-8 px-2.5 text-xs",
                  mode === m.id && "bg-indigo-600 hover:bg-indigo-700"
                )}
                onClick={() => setMode(m.id)}
              >
                {m.label}
              </Button>
            ))}
          </div>

          {mode === "day" && (
            <div className="flex items-center gap-2 pt-2">
              <Label htmlFor="ss-report-date" className="text-xs text-slate-600">
                Date
              </Label>
              <Input
                id="ss-report-date"
                type="date"
                value={date}
                max={today}
                onChange={(e) => e.target.value && setDate(e.target.value)}
                className="h-8 w-[160px] text-sm"
              />
            </div>
          )}
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50/60 px-5 py-4">
          {isLoading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Calcul du rapport…
            </div>
          ) : isError || !report ? (
            <p className="py-8 text-center text-sm text-red-600">
              Impossible de charger le rapport.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Kpi label="Expédié" value={report.totals.expedied} />
                <Kpi label="Livré" value={report.totals.delivered} />
                <Kpi label="Remis pending" value={report.totals.returned} />
                <Kpi label="En route" value={report.totals.inRoute} />
                <Kpi
                  label="Taux réussite"
                  value={
                    report.totals.successRate == null
                      ? "—"
                      : `${report.totals.successRate}%`
                  }
                  hint="livré / (livré + remis)"
                />
                <Kpi
                  label="CA livré"
                  value={`${report.totals.amountDelivered} MAD`}
                />
              </div>

              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-800">
                  Classement livreurs
                </h3>
                {activeLivreurs.length === 0 ? (
                  <p className="rounded-md border border-dashed bg-white px-3 py-6 text-center text-sm text-slate-500">
                    Aucune activité SoftSleep sur cette période.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {activeLivreurs.map((l, index) => (
                      <li
                        key={l.livreurId}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-slate-900">
                              <span className="mr-1.5 tabular-nums text-slate-400">
                                #{index + 1}
                              </span>
                              {l.name}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              Exp {l.expedied} · Liv {l.delivered} · Ret {l.returned} · Route{" "}
                              {l.inRoute}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-col items-end gap-1">
                            <Badge
                              variant="outline"
                              className={cn("text-[10px]", PERF_STYLE[l.performance])}
                            >
                              {softSleepPerfLabel(l.performance)}
                            </Badge>
                            <span className="text-xs font-semibold tabular-nums text-indigo-800">
                              {l.successRate == null ? "—" : `${l.successRate}%`}
                            </span>
                          </div>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500">
                          CA livré · {l.amountDelivered} MAD
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>

        <DialogFooter className="gap-2 border-t border-slate-100 px-5 py-3 sm:space-x-0">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Fermer
          </Button>
          <Button
            type="button"
            className="bg-indigo-600 hover:bg-indigo-700"
            disabled={!text || isLoading}
            onClick={() => void handleCopy()}
          >
            {justCopied ? (
              <>
                <Check className="mr-2 h-4 w-4" /> Copié
              </>
            ) : (
              <>
                <Copy className="mr-2 h-4 w-4" /> Copier le rapport
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
