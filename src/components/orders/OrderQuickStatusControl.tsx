import { useEffect, useMemo, useState } from "react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { OrderStatusBadge } from "@/components/orders/OrderStatusBadge";
import { DejaExpedieHint } from "@/components/orders/DejaExpedieHint";
import {
  ReportDateFields,
  emptyReportDate,
  isReportDateValid,
  type ReportDateValue,
} from "@/components/orders/ReportDateFields";
import {
  ORDER_STATUSES,
  generateAmanaTrackingCode,
  isOpenOrderStatus,
  isSoftSleepService,
  reportDateYmd,
} from "@/utils/order-utils";
import { useLivreurWorkload } from "@/hooks/useApi";
import { CalendarClock, Car } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export type QuickStatusTarget = keyof typeof ORDER_STATUSES;

/** Status targets allowed from a row, by role + current status + SoftSleep mode. */
export function getQuickStatusTargets(
  currentStatus: string,
  role: { isAdmin: boolean; isSuivi: boolean; isLivreur: boolean; isSales?: boolean },
  order?: { deliveryService?: { fulfillmentMode?: string | null } | null }
): QuickStatusTarget[] {
  const current = currentStatus?.toUpperCase();
  const softSleep = isSoftSleepService(order?.deliveryService);

  if (role.isLivreur) {
    if (isOpenOrderStatus(current) && softSleep) return ["EXPEDIE", "REPORTED", "PENDING"].filter(
      (s) => s !== current
    ) as QuickStatusTarget[];
    if (current === "EXPEDIE") return ["DELIVERED"];
    if (current === "PENDING") return ["DELIVERED", "REPORTED"];
    if (current === "REPORTED") return ["DELIVERED", "PENDING"];
    return [];
  }

  if (role.isSuivi) {
    if (softSleep) {
      // Suivi cannot Expédier SoftSleep — leave that to Admin / Livreur
      if (current === "PENDING") return ["DELIVERED", "REPORTED"];
      if (current === "REPORTED") return ["DELIVERED", "PENDING"];
      return [];
    }
    if (current === "PENDING") return ["IN_PROCESS", "DELIVERED", "REPORTED"];
    if (current === "REPORTED") return ["IN_PROCESS", "DELIVERED", "PENDING"];
    if (current === "IN_PROCESS") return ["DELIVERED", "RETURNED"];
    return [];
  }

  // ADMIN / SALES
  if (role.isAdmin || role.isSales) {
    if (role.isSales) {
      // Sales: no EXPEDIE control
      return (Object.keys(ORDER_STATUSES) as QuickStatusTarget[]).filter((s) => {
        if (s === current) return false;
        if (s === "EXPEDIE") return false;
        if (isOpenOrderStatus(current) && s === "RETURNED") return false;
        return true;
      });
    }

    if (softSleep) {
      if (isOpenOrderStatus(current)) {
        return ["EXPEDIE", "DELIVERED", "REPORTED", "PENDING"].filter(
          (s) => s !== current
        ) as QuickStatusTarget[];
      }
      if (current === "EXPEDIE") return ["DELIVERED", "PENDING"];
      if (current === "DELIVERED") return ["PENDING", "RETURNED", "EXPEDIE"];
      if (current === "RETURNED") return ["EXPEDIE", "DELIVERED", "PENDING"];
      return (Object.keys(ORDER_STATUSES) as QuickStatusTarget[]).filter((s) => {
        if (s === current) return false;
        if (s === "IN_PROCESS") return false;
        return true;
      });
    }

    return (Object.keys(ORDER_STATUSES) as QuickStatusTarget[]).filter((s) => {
      if (s === current) return false;
      if (s === "EXPEDIE") return false;
      if (isOpenOrderStatus(current) && s === "RETURNED") return false;
      return true;
    });
  }

  return [];
}

function requiresTrackingCode(from: string, to: string): boolean {
  return isOpenOrderStatus(from) && to?.toUpperCase() === "IN_PROCESS";
}

function requiresLivreurPick(from: string, to: string, isAdmin: boolean): boolean {
  return isAdmin && isOpenOrderStatus(from) && to?.toUpperCase() === "EXPEDIE";
}

function requiresRestoreMotif(from: string, to: string, isAdmin: boolean): boolean {
  return isAdmin && from?.toUpperCase() === "EXPEDIE" && to?.toUpperCase() === "PENDING";
}

type PendingChange = {
  order: any;
  nextStatus: QuickStatusTarget;
  mode: "tracking" | "confirm" | "report" | "expedie" | "restore";
};

type OrderQuickStatusControlProps = {
  order: any;
  isAdmin: boolean;
  isSuivi: boolean;
  isLivreur: boolean;
  isSales?: boolean;
  disabled?: boolean;
  onConfirmStatus: (args: {
    id: number;
    status: string;
    trackingCode?: string;
    reportedUntil?: string;
    reportReason?: string;
    assignedLivreurId?: number;
    restoreReason?: string;
  }) => void | Promise<void>;
};

/**
 * Clickable status badge with dropdown + confirm / tracking / SoftSleep dispatch dialogs.
 */
export function OrderQuickStatusControl({
  order,
  isAdmin,
  isSuivi,
  isLivreur,
  isSales = false,
  disabled,
  onConfirmStatus,
}: OrderQuickStatusControlProps) {
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [trackingCode, setTrackingCode] = useState("");
  const [report, setReport] = useState<ReportDateValue>(emptyReportDate);
  const [assignedLivreurId, setAssignedLivreurId] = useState<number | null>(null);
  const [restoreReason, setRestoreReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const serviceId = order?.deliveryServiceId ?? order?.deliveryService?.id ?? null;
  const expediePickerOpen = pending?.mode === "expedie";
  const { data: workload = [], isLoading: workloadLoading } = useLivreurWorkload(
    serviceId,
    { enabled: Boolean(expediePickerOpen && serviceId) }
  );

  const targets = useMemo(
    () =>
      getQuickStatusTargets(
        order?.status,
        { isAdmin, isSuivi, isLivreur, isSales },
        order
      ),
    [order, isAdmin, isSuivi, isLivreur, isSales]
  );

  const canReschedule =
    order?.status === "REPORTED" && (isAdmin || isSales || isSuivi || isLivreur);

  useEffect(() => {
    if (!pending) return;
    setTrackingCode(
      typeof pending.order?.trackingCode === "string" ? pending.order.trackingCode : ""
    );
    setReport(
      pending.mode === "report" && pending.order?.status === "REPORTED"
        ? {
            date: reportDateYmd(pending.order.reportedUntil) ?? "",
            reason: pending.order.reportReason ?? "",
          }
        : emptyReportDate()
    );
    setAssignedLivreurId(null);
    setRestoreReason("");
  }, [pending]);

  const requestChange = (nextStatus: QuickStatusTarget) => {
    if (disabled) return;
    if (nextStatus === order?.status && nextStatus !== "REPORTED") return;
    const mode =
      nextStatus === "REPORTED"
        ? "report"
        : requiresRestoreMotif(order?.status, nextStatus, isAdmin)
          ? "restore"
          : requiresLivreurPick(order?.status, nextStatus, isAdmin)
            ? "expedie"
            : requiresTrackingCode(order?.status, nextStatus)
              ? "tracking"
              : "confirm";
    setPending({ order, nextStatus, mode });
  };

  const closePending = () => {
    if (submitting) return;
    setPending(null);
    setTrackingCode("");
    setAssignedLivreurId(null);
    setRestoreReason("");
  };

  const submitPending = async () => {
    if (!pending) return;
    if (pending.mode === "tracking" && !trackingCode.trim()) {
      toast.error("Tracking code is required");
      return;
    }
    if (pending.mode === "report" && !isReportDateValid(report)) {
      toast.error("Choisissez une date de report (aujourd'hui ou plus tard)");
      return;
    }
    if (pending.mode === "expedie" && !assignedLivreurId) {
      toast.error("Choisissez un livreur");
      return;
    }
    if (pending.mode === "restore" && !restoreReason.trim()) {
      toast.error("Le motif est obligatoire");
      return;
    }

    setSubmitting(true);
    try {
      await onConfirmStatus({
        id: pending.order.id,
        status: pending.nextStatus,
        ...(pending.mode === "tracking" ? { trackingCode: trackingCode.trim() } : {}),
        ...(pending.mode === "report"
          ? { reportedUntil: report.date, reportReason: report.reason.trim() }
          : {}),
        ...(pending.mode === "expedie" && assignedLivreurId
          ? { assignedLivreurId }
          : {}),
        ...(pending.mode === "restore"
          ? { restoreReason: restoreReason.trim() }
          : {}),
      });
      setPending(null);
      setTrackingCode("");
      setAssignedLivreurId(null);
      setRestoreReason("");
    } finally {
      setSubmitting(false);
    }
  };

  const isReschedule = pending?.mode === "report" && pending.order?.status === "REPORTED";

  const nextLabel =
    pending && ORDER_STATUSES[pending.nextStatus]
      ? ORDER_STATUSES[pending.nextStatus].label
      : pending?.nextStatus;

  return (
    <>
      <div className="flex flex-col items-start gap-0.5">
        {targets.length === 0 && !canReschedule ? (
          <OrderStatusBadge status={order?.status} />
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={disabled}
                className="rounded-md outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-matles-500/40 disabled:opacity-60"
                onClick={(e) => e.stopPropagation()}
                aria-label={`Change status for order ${order?.id}`}
              >
                <OrderStatusBadge status={order?.status} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
              {targets.map((value) => (
                <DropdownMenuItem
                  key={value}
                  disabled={disabled}
                  onSelect={() => requestChange(value)}
                >
                  {ORDER_STATUSES[value].label}
                </DropdownMenuItem>
              ))}
              {canReschedule && (
                <DropdownMenuItem
                  disabled={disabled}
                  onSelect={() => requestChange("REPORTED")}
                >
                  <CalendarClock className="mr-2 h-4 w-4 text-orange-600" />
                  Modifier la date de report
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <DejaExpedieHint order={order} />
        {order?.status === "EXPEDIE" && order?.assignedLivreur?.name && (
          <p
            className="max-w-[140px] truncate text-[10px] leading-tight text-indigo-700"
            title={`En route · ${order.assignedLivreur.name}`}
          >
            {order.assignedLivreur.name}
          </p>
        )}
      </div>

      <Dialog
        open={Boolean(pending)}
        onOpenChange={(open) => {
          if (!open) closePending();
        }}
      >
        <DialogContent className="sm:max-w-[440px]" onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>
              {pending?.mode === "tracking"
                ? "Tracking code requis"
                : pending?.mode === "report"
                  ? isReschedule
                    ? "Modifier la date de report"
                    : "Reporter la commande"
                  : pending?.mode === "expedie"
                    ? "Expédier (SoftSleep)"
                    : pending?.mode === "restore"
                      ? "Remettre en Pending"
                      : "Confirmer le statut"}
            </DialogTitle>
            <DialogDescription>
              Commande #{pending?.order?.id} —{" "}
              {ORDER_STATUSES[pending?.order?.status as QuickStatusTarget]?.label ||
                pending?.order?.status}
              {!isReschedule && <> → {nextLabel}</>}
            </DialogDescription>
          </DialogHeader>

          {pending?.mode === "report" ? (
            <ReportDateFields
              value={report}
              onChange={setReport}
              idPrefix={`quick-report-${pending.order?.id}`}
            />
          ) : pending?.mode === "tracking" ? (
            <div className="space-y-3 py-1">
              <p className="text-sm text-slate-600">
                Pour passer en <strong>In Process</strong>, saisissez le code tracking puis
                confirmez.
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="quick-tracking">Tracking code</Label>
                <div className="flex gap-2">
                  <Input
                    id="quick-tracking"
                    value={trackingCode}
                    onChange={(e) => setTrackingCode(e.target.value)}
                    placeholder="Tracking code"
                    autoFocus
                    className="h-10 border-slate-200"
                  />
                  {pending?.order?.id != null && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="h-10 w-10 shrink-0 border-slate-200"
                      onClick={() => {
                        const code = generateAmanaTrackingCode(pending.order.id);
                        setTrackingCode(code);
                        toast.success(`Code généré: ${code}`);
                      }}
                      aria-label="Generate Amana tracking code"
                    >
                      <Car className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ) : pending?.mode === "expedie" ? (
            <div className="space-y-3 py-1">
              <p className="text-sm text-slate-600">
                Choisissez le livreur qui prend cette commande en charge.
              </p>
              {workloadLoading ? (
                <p className="text-sm text-muted-foreground">Chargement des livreurs…</p>
              ) : workload.length === 0 ? (
                <p className="text-sm text-red-600">
                  Aucun livreur SoftSleep sur ce service. Assignez un livreur au service.
                </p>
              ) : (
                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {workload.map((row) => {
                    const selected = assignedLivreurId === row.livreurId;
                    return (
                      <button
                        key={row.livreurId}
                        type="button"
                        onClick={() => setAssignedLivreurId(row.livreurId)}
                        className={cn(
                          "flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm transition",
                          selected
                            ? "border-indigo-500 bg-indigo-50 text-indigo-900"
                            : "border-slate-200 hover:border-slate-300"
                        )}
                      >
                        <span className="font-medium">{row.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {row.expedieCount} en route
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : pending?.mode === "restore" ? (
            <div className="space-y-3 py-1">
              <p className="text-sm text-slate-600">
                Indiquez pourquoi cette commande Expédié n&apos;a pas été livrée. Le motif reste
                dans l&apos;historique.
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="restore-reason">Motif (obligatoire)</Label>
                <textarea
                  id="restore-reason"
                  value={restoreReason}
                  onChange={(e) => setRestoreReason(e.target.value)}
                  rows={3}
                  autoFocus
                  placeholder="Ex: client absent, adresse incorrecte, refus…"
                  className="flex min-h-[88px] w-full rounded-md border border-slate-200 bg-background px-3 py-2 text-sm"
                />
              </div>
            </div>
          ) : (
            <p className="py-1 text-sm text-slate-600">
              Confirmer le passage au statut <strong>{nextLabel}</strong> ?
            </p>
          )}

          <DialogFooter className="gap-2 sm:space-x-0">
            <Button
              type="button"
              variant="outline"
              onClick={closePending}
              disabled={submitting}
              className="border-slate-200"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => void submitPending()}
              disabled={
                submitting ||
                (pending?.mode === "tracking" && !trackingCode.trim()) ||
                (pending?.mode === "report" && !isReportDateValid(report)) ||
                (pending?.mode === "expedie" && !assignedLivreurId) ||
                (pending?.mode === "restore" && !restoreReason.trim())
              }
              className="bg-matles-600 hover:bg-matles-700"
            >
              {submitting ? "Saving..." : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
