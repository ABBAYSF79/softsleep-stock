import { describe, expect, it } from "vitest";
import {
  amanaPickupInfo,
  amanaTransitInfo,
  amanaTransitSegmentTone,
} from "@/utils/amanaTransit";

const now = new Date(2026, 11, 7, 17, 0);
const daysAgo = (n: number, hour = 9) => new Date(2026, 11, 7 - n, hour, 0);

describe("amanaTransitInfo", () => {
  it("returns null without a departure date", () => {
    expect(amanaTransitInfo({ departureAt: null, now })).toBeNull();
    expect(amanaTransitInfo({ departureAt: "not-a-date", now })).toBeNull();
  });

  it("counts calendar days (J+0 on departure day, J+1 after midnight)", () => {
    expect(amanaTransitInfo({ departureAt: daysAgo(0), now })?.days).toBe(0);
    expect(amanaTransitInfo({ departureAt: daysAgo(1, 23), now })?.days).toBe(1);
  });

  it("uses normal / watch / late thresholds", () => {
    expect(amanaTransitInfo({ departureAt: daysAgo(3), now })).toMatchObject({
      tone: "normal",
      label: "Dans les délais",
    });
    expect(amanaTransitInfo({ departureAt: daysAgo(4), now })?.tone).toBe("watch");
    expect(amanaTransitInfo({ departureAt: daysAgo(6), now })?.tone).toBe("watch");
    expect(amanaTransitInfo({ departureAt: daysAgo(7), now })).toMatchObject({
      tone: "late",
      label: "En retard",
    });
  });

  it("caps filled segments to the scale and shows at least one", () => {
    expect(amanaTransitInfo({ departureAt: daysAgo(0), now })?.filledSegments).toBe(1);
    expect(amanaTransitInfo({ departureAt: daysAgo(25), now })?.filledSegments).toBe(10);
  });

  it("freezes on the delivery date once Amana delivered", () => {
    const info = amanaTransitInfo({ departureAt: daysAgo(9), deliveredAt: daysAgo(7), now });
    expect(info).toMatchObject({ days: 2, tone: "done", label: "Livrée en 2 jours" });
  });
});

describe("amanaPickupInfo", () => {
  it("returns null without a date", () => {
    expect(amanaPickupInfo({ since: null, now })).toBeNull();
  });

  it("counts down the days before the parcel goes back", () => {
    expect(amanaPickupInfo({ since: daysAgo(1), now, holdDays: 7 })).toMatchObject({
      daysAtPostOffice: 1,
      daysLeft: 6,
      tone: "ok",
      label: "Retour dans 6 jours",
    });
    expect(amanaPickupInfo({ since: daysAgo(6), now, holdDays: 7 })).toMatchObject({
      daysLeft: 1,
      tone: "soon",
      label: "Retour dans 1 jour",
    });
  });

  it("flags the last day and overdue parcels", () => {
    expect(amanaPickupInfo({ since: daysAgo(7), now, holdDays: 7 })).toMatchObject({
      tone: "overdue",
      label: "Dernier jour avant retour",
    });
    expect(amanaPickupInfo({ since: daysAgo(9), now, holdDays: 7 })).toMatchObject({
      daysLeft: -2,
      tone: "overdue",
      label: "Délai dépassé de 2 jours",
    });
  });
});

describe("amanaTransitSegmentTone", () => {
  it("colors segments by their day", () => {
    expect([0, 2, 3, 5, 6, 9].map(amanaTransitSegmentTone)).toEqual([
      "normal",
      "normal",
      "watch",
      "watch",
      "late",
      "late",
    ]);
  });
});
