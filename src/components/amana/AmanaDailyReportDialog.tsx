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
import { useAmanaDailyReport } from "@/hooks/useApi";
import {
  amanaDailyReportCount,
  buildAmanaDailyReportText,
  formatReportMad,
} from "@/utils/amanaDailyReport";
import { amanaParcelDotClass } from "@/utils/amanaParcelStatus";
import { toYmd } from "@/utils/order-utils";
import { copyText } from "@/utils/clipboard";
import { cn } from "@/lib/utils";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

function Kpi({
  label,
  value,
  hint,
  accent,
}: {
  label: string;
  value: number | string;
  hint?: string;
  accent: string;
}) {
  return (
    <div className={cn("rounded-md border border-l-[3px] bg-white px-2.5 py-2", accent)}>
      <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-400">{label}</p>
      <p className="text-lg font-semibold leading-tight tabular-nums text-slate-900">{value}</p>
      {hint ? <p className="truncate text-[11px] text-slate-500">{hint}</p> : null}
    </div>
  );
}

export function AmanaDailyReportDialog({ open, onOpenChange }: Props) {
  const today = toYmd(new Date());
  const [date, setDate] = useState(today);
  const [justCopied, setJustCopied] = useState(false);

  useEffect(() => {
    if (open) {
      setDate(toYmd(new Date()));
      setJustCopied(false);
    }
  }, [open]);

  const { data: report, isLoading, isError } = useAmanaDailyReport(open ? date : null);
  const text = useMemo(() => (report ? buildAmanaDailyReportText(report) : ""), [report]);
  const changes = report?.amanaStatusChanges.filter((s) => s.count > 0) ?? [];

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
      <DialogContent className="flex max-h-[min(92vh,760px)] w-[calc(100vw-1.25rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[560px]">
        <DialogHeader className="space-y-1 border-b border-slate-100 px-5 pb-3 pt-5 text-left">
          <DialogTitle className="flex items-center gap-2 text-base">
            <ClipboardList className="h-4 w-4 text-slate-600" />
            Rapport du jour
          </DialogTitle>
          <DialogDescription className="text-xs">
            Envois, mises à jour Amana et commandes clôturées pour la journée choisie.
          </DialogDescription>
          <div className="flex items-center gap-2 pt-2">
            <Label htmlFor="amana-report-date" className="text-xs text-slate-600">
              Date
            </Label>
            <Input
              id="amana-report-date"
              type="date"
              value={date}
              max={today}
              onChange={(e) => e.target.value && setDate(e.target.value)}
              className="h-8 w-[160px] text-sm"
            />
            {date !== today && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs"
                onClick={() => setDate(today)}
              >
                Aujourd'hui
              </Button>
            )}
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50/60 px-5 py-4">
          {isLoading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Calcul du rapport…
            </div>
          ) : isError || !report ? (
            <p className="py-10 text-center text-sm text-red-600">Impossible de charger le rapport</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Kpi label="Envoyées" value={report.departed} accent="border-l-slate-800" />
                <Kpi
                  label="Livrées (Amana)"
                  value={amanaDailyReportCount(report, "LIVREE")}
                  accent="border-l-green-500"
                />
                <Kpi
                  label="Refusées"
                  value={amanaDailyReportCount(report, "REFUSE_PAR_CLIENT")}
                  accent="border-l-red-500"
                />
                <Kpi
                  label="Arrivées à la poste"
                  value={amanaDailyReportCount(report, "A_RECUPERER")}
                  accent="border-l-orange-500"
                />
                <Kpi
                  label="Clôturées livrées"
                  value={report.ordersDelivered.count}
                  hint={formatReportMad(report.ordersDelivered.amount)}
                  accent="border-l-emerald-500"
                />
                {report.isToday && (
                  <Kpi
                    label="À la poste (actuel)"
                    value={report.snapshot.atPostOffice}
                    hint={`${report.snapshot.totalActive} colis en cours`}
                    accent="border-l-amber-500"
                  />
                )}
              </div>

              <section>
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                  Mises à jour Amana
                </p>
                {changes.length === 0 ? (
                  <p className="rounded-md border border-dashed border-slate-200 bg-white px-3 py-3 text-center text-xs text-muted-foreground">
                    Aucune mise à jour de statut ce jour-là
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-100 rounded-md border bg-white">
                    {changes.map((s) => (
                      <li key={s.code} className="flex items-center justify-between px-3 py-1.5 text-sm">
                        <span className="flex min-w-0 items-center gap-2 text-slate-700">
                          <span
                            aria-hidden
                            className={cn("h-2 w-2 shrink-0 rounded-full", amanaParcelDotClass(s.code))}
                          />
                          <span className="truncate">{s.label}</span>
                        </span>
                        <span className="font-semibold tabular-nums text-slate-900">{s.count}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section>
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                  Aperçu WhatsApp
                </p>
                <pre
                  aria-label="Rapport WhatsApp"
                  className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border bg-white px-3 py-2.5 font-sans text-xs leading-relaxed text-slate-700"
                >
                  {text}
                </pre>
              </section>
            </>
          )}
        </div>

        <DialogFooter className="gap-2 border-t bg-white px-5 py-3 sm:space-x-0">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Fermer
          </Button>
          <Button
            type="button"
            size="sm"
            className="gap-1.5 bg-[#25D366] text-white hover:bg-[#1ebe57]"
            disabled={!text}
            onClick={handleCopy}
          >
            {justCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {justCopied ? "Copié" : "Copier pour WhatsApp"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
