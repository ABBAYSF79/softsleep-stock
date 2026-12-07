import { Mailbox } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  AMANA_PICKUP_HOLD_DAYS,
  amanaPickupInfo,
  type AmanaPickupTone,
} from "@/utils/amanaTransit";

const BADGE_CLASS: Record<AmanaPickupTone, string> = {
  ok: "bg-amber-50 text-amber-800 ring-amber-600/20",
  soon: "bg-orange-50 text-orange-700 ring-orange-600/20",
  overdue: "bg-red-50 text-red-700 ring-red-600/20",
};

const FILL_CLASS: Record<AmanaPickupTone, string> = {
  ok: "bg-amber-400",
  soon: "bg-orange-500",
  overdue: "bg-red-500",
};

const LABEL_CLASS: Record<AmanaPickupTone, string> = {
  ok: "text-amber-800",
  soon: "text-orange-700",
  overdue: "text-red-700",
};

type Props = {
  /** When the parcel became "Envoi à récupérer" */
  since?: string | null;
  now?: Date;
  className?: string;
};

export function AmanaPickupCountdown({ since, now, className }: Props) {
  const info = amanaPickupInfo({ since, now });
  if (!info) return null;

  const filled = Math.min(AMANA_PICKUP_HOLD_DAYS, Math.max(1, info.daysAtPostOffice));

  return (
    <div
      className={cn("flex items-center gap-2.5", className)}
      title={`À la poste depuis ${info.daysAtPostOffice} j · conservé ${AMANA_PICKUP_HOLD_DAYS} j avant retour`}
    >
      <span
        className={cn(
          "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-semibold tabular-nums ring-1 ring-inset",
          BADGE_CLASS[info.tone]
        )}
      >
        <Mailbox className="h-3 w-3" aria-hidden />
        {info.daysAtPostOffice}/{AMANA_PICKUP_HOLD_DAYS} j
      </span>

      <div className="min-w-0 flex-1">
        <div
          className="flex gap-[3px]"
          role="meter"
          aria-label="Jours à la poste avant retour"
          aria-valuemin={0}
          aria-valuemax={AMANA_PICKUP_HOLD_DAYS}
          aria-valuenow={Math.min(info.daysAtPostOffice, AMANA_PICKUP_HOLD_DAYS)}
          aria-valuetext={info.label}
        >
          {Array.from({ length: AMANA_PICKUP_HOLD_DAYS }, (_, i) => (
            <span
              key={i}
              className={cn(
                "h-1.5 flex-1 rounded-full",
                i < filled ? FILL_CLASS[info.tone] : "bg-slate-200/80"
              )}
            />
          ))}
        </div>
        <div className="mt-1 flex items-center justify-between text-[10px] leading-none">
          <span className={cn("font-medium", LABEL_CLASS[info.tone])}>{info.label}</span>
          <span className="text-slate-400">À la poste</span>
        </div>
      </div>
    </div>
  );
}
