import { Timer } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  AMANA_TRANSIT_NORMAL_MAX_DAYS,
  AMANA_TRANSIT_SCALE_DAYS,
  AMANA_TRANSIT_WATCH_MAX_DAYS,
  amanaTransitInfo,
  amanaTransitSegmentTone,
  type AmanaTransitTone,
} from "@/utils/amanaTransit";

const FILLED_CLASS: Record<Exclude<AmanaTransitTone, "done">, string> = {
  normal: "bg-emerald-500",
  watch: "bg-amber-500",
  late: "bg-red-500",
};

const BADGE_CLASS: Record<AmanaTransitTone, string> = {
  normal: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
  watch: "bg-amber-50 text-amber-700 ring-amber-600/20",
  late: "bg-red-50 text-red-700 ring-red-600/15",
  done: "bg-slate-100 text-slate-700 ring-slate-600/10",
};

const LABEL_CLASS: Record<AmanaTransitTone, string> = {
  normal: "text-emerald-700",
  watch: "text-amber-700",
  late: "text-red-700",
  done: "text-slate-600",
};

type Props = {
  departureAt?: string | null;
  /** Set when Amana marked the parcel delivered: the meter freezes on the delivery time. */
  deliveredAt?: string | null;
  now?: Date;
  className?: string;
};

export function AmanaTransitMeter({ departureAt, deliveredAt, now, className }: Props) {
  const info = amanaTransitInfo({ departureAt, deliveredAt, now });
  if (!info) return null;

  const overflow = info.days > AMANA_TRANSIT_SCALE_DAYS;
  const title =
    `Jour ${info.days} depuis le départ Amana · ` +
    `normal ≤ ${AMANA_TRANSIT_NORMAL_MAX_DAYS} j, à surveiller ≤ ${AMANA_TRANSIT_WATCH_MAX_DAYS} j`;

  return (
    <div className={cn("flex items-center gap-2.5", className)} title={title}>
      <span
        className={cn(
          "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-semibold tabular-nums ring-1 ring-inset",
          BADGE_CLASS[info.tone]
        )}
      >
        <Timer className="h-3 w-3" aria-hidden />
        J+{info.days}
      </span>

      <div className="min-w-0 flex-1">
        <div
          className="flex gap-[3px]"
          role="meter"
          aria-label="Jours depuis le départ Amana"
          aria-valuemin={0}
          aria-valuemax={AMANA_TRANSIT_SCALE_DAYS}
          aria-valuenow={Math.min(info.days, AMANA_TRANSIT_SCALE_DAYS)}
          aria-valuetext={`J+${info.days} · ${info.label}`}
        >
          {Array.from({ length: AMANA_TRANSIT_SCALE_DAYS }, (_, i) => {
            const filled = i < info.filledSegments;
            return (
              <span
                key={i}
                className={cn(
                  "h-1.5 flex-1 rounded-full transition-colors",
                  !filled && "bg-slate-200/80",
                  filled && info.tone === "done" && "bg-slate-400",
                  filled && info.tone !== "done" && FILLED_CLASS[amanaTransitSegmentTone(i)]
                )}
              />
            );
          })}
        </div>
        <div className="mt-1 flex items-center justify-between text-[10px] leading-none">
          <span className={cn("font-medium", LABEL_CLASS[info.tone])}>{info.label}</span>
          <span className="tabular-nums text-slate-400">
            {overflow ? `${AMANA_TRANSIT_SCALE_DAYS}+ j` : `${AMANA_TRANSIT_SCALE_DAYS} j`}
          </span>
        </div>
      </div>
    </div>
  );
}
