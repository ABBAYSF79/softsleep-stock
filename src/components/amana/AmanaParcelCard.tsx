import type { ReactNode } from "react";
import {
  Banknote,
  CheckCircle2,
  Copy,
  Eye,
  History,
  Loader2,
  MapPin,
  MessageCircle,
  NotebookPen,
  Pencil,
  Phone,
  PlayCircle,
  ScanBarcode,
  StickyNote,
} from "lucide-react";
import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AmanaParcelStatusBadge } from "@/components/amana/AmanaParcelStatusBadge";
import { AmanaTransitMeter } from "@/components/amana/AmanaTransitMeter";
import { AmanaPickupCountdown } from "@/components/amana/AmanaPickupCountdown";
import type {
  AmanaManagementOrderRow,
  AmanaParcelStatusOption,
} from "@/hooks/useApi";
import { cn } from "@/lib/utils";

function parseDate(value?: string | null): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function DateCell({
  label,
  title,
  value,
}: {
  label: string;
  title?: string;
  value?: string | null;
}) {
  const d = parseDate(value);
  return (
    <div className="min-w-0 px-3 first:pl-0 last:pr-0">
      <dt
        className="truncate text-[10px] font-medium uppercase tracking-[0.06em] text-slate-400"
        title={title ?? label}
      >
        {label}
      </dt>
      {d ? (
        <dd className="mt-0.5 leading-tight">
          <span className="block text-xs font-semibold tabular-nums text-slate-800">
            {format(d, "dd/MM/yyyy")}
          </span>
          <span className="block text-[11px] tabular-nums text-slate-500">
            {format(d, "HH:mm")}
          </span>
        </dd>
      ) : (
        <dd className="mt-0.5 text-xs font-medium text-slate-400">—</dd>
      )}
    </div>
  );
}

function formatMad(value?: string | null): string | null {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return `${n.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} MAD`;
}

function TrackingIconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={label}
          className="h-7 w-7 shrink-0 rounded-md text-slate-500 hover:bg-white hover:text-slate-900 hover:shadow-sm"
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

type Props = {
  order: AmanaManagementOrderRow;
  statusCatalog: AmanaParcelStatusOption[];
  canMutateStatus: boolean;
  isLoadingDetails?: boolean;
  onViewDetails: () => void;
  onViewHistory: () => void;
  onOpenSuivi: () => void;
  onUpdateStatus: () => void;
  onOpenBarcode: () => void;
  onCopyTracking: () => void;
  onMarkDelivered?: () => void;
  isMarkingDelivered?: boolean;
  onOpenWhatsApp?: () => void;
  isLoadingWhatsApp?: boolean;
  selected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  className?: string;
};

export function AmanaParcelCard({
  order,
  statusCatalog,
  canMutateStatus,
  isLoadingDetails,
  onViewDetails,
  onViewHistory,
  onOpenSuivi,
  onUpdateStatus,
  onOpenBarcode,
  onCopyTracking,
  onMarkDelivered,
  isMarkingDelivered,
  onOpenWhatsApp,
  isLoadingWhatsApp,
  selected = false,
  onSelectedChange,
  className,
}: Props) {
  const tracking = order.amanaTracking;
  const trackingCode = order.trackingCode?.trim() || "";
  const address = order.address?.trim() || "";
  // Backend source of truth for init date (inProcessAt or legacy createdAt fallback)
  const departureAt = tracking?.initialStatusAt ?? null;
  const isAmanaDelivered = tracking?.status?.code === "LIVREE";
  const isAtPostOffice = tracking?.status?.code === "A_RECUPERER";
  const amountToCollect = formatMad(order.totalAmount);
  const lastNote = tracking?.lastNote ?? null;
  const lastNoteAt = parseDate(lastNote?.changedAt);
  const showMarkDelivered =
    canMutateStatus &&
    Boolean(onMarkDelivered) &&
    isAmanaDelivered &&
    order.orderStatus === "IN_PROCESS";

  return (
    <article
      className={cn(
        "group flex h-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-all duration-200 hover:-translate-y-px hover:border-slate-300 hover:shadow-md",
        selected && "border-slate-900/70 ring-2 ring-slate-900/10 hover:border-slate-900/70",
        className
      )}
    >
      <div className="flex flex-1 flex-col px-4 pt-3.5">
        {/* A. Header */}
        <header className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            {onSelectedChange && (
              <Checkbox
                checked={selected}
                onCheckedChange={(v) => onSelectedChange(v === true)}
                aria-label={`Sélectionner la commande #${order.id}`}
                className="mt-[3px] border-slate-300 data-[state=checked]:border-slate-900 data-[state=checked]:bg-slate-900 [&_svg]:h-3 [&_svg]:w-3"
              />
            )}
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">
                Commande
              </p>
              <p className="text-base font-semibold leading-tight tabular-nums tracking-tight text-slate-900">
                #{order.id}
              </p>
            </div>
          </div>
          {tracking?.status ? (
            <AmanaParcelStatusBadge
              status={tracking.status}
              catalog={statusCatalog}
              withDot
              className="mt-0.5 max-w-[62%] shrink-0 rounded-full px-2.5 py-0.5 text-[11px] leading-snug"
            />
          ) : (
            <Badge
              variant="outline"
              className="mt-0.5 shrink-0 rounded-full border-dashed border-amber-300 bg-amber-50/60 px-2.5 py-0.5 text-[11px] font-medium text-amber-800"
            >
              <span aria-hidden className="mr-1.5 h-1.5 w-1.5 rounded-full bg-amber-500" />
              Non initialisé
            </Badge>
          )}
        </header>

        {/* B. Customer & destination */}
        <section className="mt-3 min-w-0">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <p className="truncate text-[15px] font-semibold leading-snug text-slate-900" title={order.customerName}>
              {order.customerName}
            </p>
            {amountToCollect && (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-emerald-800 ring-1 ring-inset ring-emerald-600/15"
                title="Montant à encaisser par Amana"
                aria-label={`À encaisser : ${amountToCollect}`}
              >
                <Banknote className="h-3.5 w-3.5" aria-hidden />
                {amountToCollect}
              </span>
            )}
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-x-3 text-xs text-slate-600">
            <span className="flex min-w-0 shrink-0 items-center gap-1.5 tabular-nums">
              <Phone className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              {order.phone || "—"}
            </span>
            <span aria-hidden className="h-3 w-px shrink-0 bg-slate-200" />
            <span className="flex min-w-0 items-center gap-1.5 font-medium text-slate-700">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="truncate">{order.city || "—"}</span>
            </span>
          </div>
          {address ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <p className="mt-1 cursor-default truncate text-xs text-slate-500">{address}</p>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">{address}</TooltipContent>
            </Tooltip>
          ) : (
            <p className="mt-1 text-xs text-slate-400">Adresse non renseignée</p>
          )}
        </section>

        {/* C. Tracking code */}
        <section className="mt-3 flex min-w-0 items-center gap-2 rounded-lg border border-slate-200/80 bg-slate-50 py-2 pl-3 pr-1.5">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">
              Tracking code
            </p>
            {trackingCode ? (
              <p
                className="truncate font-mono text-[13px] font-semibold tracking-wide text-slate-900"
                title={trackingCode}
              >
                {trackingCode}
              </p>
            ) : (
              <p className="text-xs font-medium text-amber-700">Sans code de suivi</p>
            )}
          </div>
          {trackingCode && (
            <div className="flex shrink-0 items-center gap-0.5">
              <TrackingIconButton label="Code-barres" onClick={onOpenBarcode}>
                <ScanBarcode />
              </TrackingIconButton>
              <TrackingIconButton label="Copier" onClick={onCopyTracking}>
                <Copy />
              </TrackingIconButton>
            </div>
          )}
        </section>

        {isAtPostOffice ? (
          <AmanaPickupCountdown className="mt-3" since={tracking?.lastStatusAt} />
        ) : (
          <AmanaTransitMeter
            className="mt-3"
            departureAt={departureAt ?? order.inProcessAt}
            deliveredAt={isAmanaDelivered ? tracking?.lastStatusAt : null}
          />
        )}

        {lastNote && (
          <div
            className="mt-3 rounded-md border border-l-2 border-slate-100 border-l-amber-400 bg-slate-50/70 px-2.5 py-1.5"
            aria-label="Dernière note"
          >
            <p className="flex items-start gap-1.5 text-xs leading-snug text-slate-700">
              <StickyNote className="mt-px h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden />
              <span className="line-clamp-2 break-words" title={lastNote.note}>
                {lastNote.note}
              </span>
            </p>
            <p className="mt-0.5 truncate pl-5 text-[10px] text-slate-500">
              {[
                lastNote.changedByName,
                lastNoteAt && format(lastNoteAt, "dd/MM HH:mm"),
                lastNote.status?.label,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
        )}

        {/* D. Dates */}
        <dl className="mb-3.5 mt-3 grid grid-cols-3 divide-x divide-slate-100">
          <DateCell label="Création" value={order.createdAt} />
          <DateCell label="Départ Amana" value={departureAt} />
          <DateCell
            label="Dernière modif."
            title="Dernière modification"
            value={tracking?.lastStatusAt}
          />
        </dl>
      </div>

      {showMarkDelivered && (
        <div className="flex items-center justify-between gap-2 border-t border-green-100 bg-green-50/70 px-3 py-2">
          <p className="min-w-0 text-[11px] leading-snug text-green-800">
            Colis livré par Amana. La commande est encore <span className="font-semibold">en cours</span>.
          </p>
          <Button
            type="button"
            size="sm"
            className="h-7 shrink-0 gap-1.5 bg-green-600 px-2.5 text-xs font-medium text-white shadow-sm hover:bg-green-700 [&_svg]:size-3.5"
            disabled={isMarkingDelivered}
            onClick={onMarkDelivered}
          >
            <CheckCircle2 />
            Marquer livrée
          </Button>
        </div>
      )}

      {/* E. Actions */}
      <footer className="flex items-center gap-1.5 border-t border-slate-100 bg-slate-50/60 px-3 py-2.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 w-8 shrink-0 bg-white p-0 [&_svg]:size-3.5 text-slate-700 shadow-none hover:text-slate-900"
          disabled={isLoadingDetails}
          onClick={onViewDetails}
          title="Détails"
          aria-label="Détails"
        >
          <Eye />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 w-8 shrink-0 bg-white p-0 [&_svg]:size-3.5 text-slate-700 shadow-none hover:text-slate-900"
          disabled={!tracking}
          onClick={onViewHistory}
          title="Historique"
          aria-label="Historique"
        >
          <History />
        </Button>
        {onOpenWhatsApp && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 w-8 shrink-0 bg-white p-0 [&_svg]:size-3.5 text-[#128C7E] shadow-none hover:border-[#25D366]/50 hover:bg-[#25D366]/10 hover:text-[#075E54]"
            disabled={!order.phone?.trim() || isLoadingWhatsApp}
            onClick={onOpenWhatsApp}
            title={order.phone?.trim() ? "WhatsApp client" : "Numéro client manquant"}
            aria-label="WhatsApp client"
          >
            {isLoadingWhatsApp ? <Loader2 className="animate-spin" /> : <MessageCircle />}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 shrink-0 gap-1.5 bg-white px-2.5 [&_svg]:size-3.5 text-xs font-medium text-slate-700 shadow-none hover:text-slate-900"
          onClick={onOpenSuivi}
        >
          <NotebookPen />
          Suivi
        </Button>
        {canMutateStatus && (
          <Button
            type="button"
            size="sm"
            className="h-8 min-w-0 flex-[1.45] gap-1.5 px-2 [&_svg]:size-3.5 text-xs font-medium shadow-sm"
            onClick={onUpdateStatus}
            title={tracking ? "Modifier le statut" : "Initialiser le suivi Amana"}
          >
            {tracking ? <Pencil /> : <PlayCircle />}
            <span className="truncate">{tracking ? "Modifier" : "Initialiser le suivi"}</span>
          </Button>
        )}
      </footer>
    </article>
  );
}
