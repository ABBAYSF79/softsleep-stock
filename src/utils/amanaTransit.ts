import { differenceInCalendarDays } from "date-fns";

/** Days shown on the transit meter; longer transits keep the bar full. */
export const AMANA_TRANSIT_SCALE_DAYS = 10;
/** Up to this many days in transit is normal for Amana. */
export const AMANA_TRANSIT_NORMAL_MAX_DAYS = 3;
/** Up to this many days is worth watching; beyond is late. */
export const AMANA_TRANSIT_WATCH_MAX_DAYS = 6;

export type AmanaTransitTone = "normal" | "watch" | "late" | "done";

export type AmanaTransitInfo = {
  days: number;
  tone: AmanaTransitTone;
  label: string;
  filledSegments: number;
};

function parse(value?: string | Date | null): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toneForDays(days: number): Exclude<AmanaTransitTone, "done"> {
  if (days <= AMANA_TRANSIT_NORMAL_MAX_DAYS) return "normal";
  if (days <= AMANA_TRANSIT_WATCH_MAX_DAYS) return "watch";
  return "late";
}

const TONE_LABEL: Record<Exclude<AmanaTransitTone, "done">, string> = {
  normal: "Dans les délais",
  watch: "À surveiller",
  late: "En retard",
};

/**
 * Calendar days since the parcel left (J+0 = departure day).
 * When `deliveredAt` is given, measures departure → delivery instead.
 */
export function amanaTransitInfo(args: {
  departureAt?: string | Date | null;
  deliveredAt?: string | Date | null;
  now?: Date;
}): AmanaTransitInfo | null {
  const departure = parse(args.departureAt);
  if (!departure) return null;
  const delivered = parse(args.deliveredAt);
  const end = delivered ?? args.now ?? new Date();
  const days = Math.max(0, differenceInCalendarDays(end, departure));
  const filledSegments = Math.min(AMANA_TRANSIT_SCALE_DAYS, Math.max(1, days));

  if (delivered) {
    return {
      days,
      tone: "done",
      label: days === 0 ? "Livrée le jour même" : `Livrée en ${days} jour${days === 1 ? "" : "s"}`,
      filledSegments,
    };
  }

  const tone = toneForDays(days);
  return { days, tone, label: TONE_LABEL[tone], filledSegments };
}

/** Days the post office keeps a parcel waiting for pickup before sending it back. */
export const AMANA_PICKUP_HOLD_DAYS = 7;

export type AmanaPickupTone = "ok" | "soon" | "overdue";

export type AmanaPickupInfo = {
  daysAtPostOffice: number;
  daysLeft: number;
  tone: AmanaPickupTone;
  label: string;
};

/** Countdown for a parcel waiting at the post office ("Envoi à récupérer") since `since`. */
export function amanaPickupInfo(args: {
  since?: string | Date | null;
  now?: Date;
  holdDays?: number;
}): AmanaPickupInfo | null {
  const since = parse(args.since);
  if (!since) return null;
  const hold = args.holdDays ?? AMANA_PICKUP_HOLD_DAYS;
  const daysAtPostOffice = Math.max(0, differenceInCalendarDays(args.now ?? new Date(), since));
  const daysLeft = hold - daysAtPostOffice;

  if (daysLeft < 0) {
    const over = -daysLeft;
    return {
      daysAtPostOffice,
      daysLeft,
      tone: "overdue",
      label: `Délai dépassé de ${over} jour${over === 1 ? "" : "s"}`,
    };
  }
  if (daysLeft === 0) {
    return { daysAtPostOffice, daysLeft, tone: "overdue", label: "Dernier jour avant retour" };
  }
  return {
    daysAtPostOffice,
    daysLeft,
    tone: daysLeft <= 2 ? "soon" : "ok",
    label: `Retour dans ${daysLeft} jour${daysLeft === 1 ? "" : "s"}`,
  };
}

/** Tone of the segment at `index` (0-based): colors follow the day thresholds. */
export function amanaTransitSegmentTone(index: number): Exclude<AmanaTransitTone, "done"> {
  return toneForDays(index + 1);
}
