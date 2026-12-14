import { describe, expect, it } from "vitest";
import type { RawOrder } from "@/lib/engine";
import { dayPoints, summarizeForHistory, type SeriesRow } from "@/lib/historyCalc";

/** A unit with sensible defaults: WH1 / D2C / Shopify / Mattress, created 10:00 on the 11th (CPT 15:00). */
const u = (o: Partial<RawOrder>): RawOrder =>
  ({
    unit_key: Math.random().toString(36),
    facility_code: "WH1",
    facility: "Warehouse One",
    location: "PNQ",
    channel_group: "D2C",
    channel: "Shopify",
    categories: ["Mattress"],
    created_at: "2026-12-11 10:00",
    cpt_at: "2026-12-11 15:00",
    rts_at: null,
    stage_rank: 1,
    ...o,
  }) as RawOrder;

const DATA = "2026-12-12 11:10";
const first = u({ created_at: "2026-12-10 18:30", cpt_at: "2026-12-10 22:00", stage_rank: 5, rts_at: "2026-12-10 21:00" }); // earliest order

describe("summarizeForHistory — daily", () => {
  it("stores closed windows with Met / Late RTS / Breached / Unfulfillable; open windows are skipped", () => {
    const { daily } = summarizeForHistory(
      [
        first,
        u({ stage_rank: 5, rts_at: "2026-12-11 14:00" }), // met
        u({ stage_rank: 6, rts_at: "2026-12-11 16:00" }), // late RTS
        u({ stage_rank: 3 }), // breached
        u({ stage_rank: 0 }), // unfulfillable
        u({ created_at: "2026-12-12 09:00", cpt_at: "2026-12-12 15:00" }), // CPT after data time → not stored
      ],
      DATA,
    );
    const w = daily.filter((r) => r.cpt_date === "2026-12-11" && r.cpt_window === "CPT15");
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ total: 4, met: 1, late_rts: 1, breached: 1, unfulfillable: 1, facility: "Warehouse One", category: "Mattress" });
    expect(daily.some((r) => r.cpt_date === "2026-12-12" && r.cpt_window !== "BACKLOG")).toBe(false);
  });

  it("skips a window that opened before the earliest order in the data (incomplete first day)", () => {
    // first order 18:30 on the 10th → CPT 22:00 window (opens 15:00) and CPT 15:00 on the 11th (opens 19:00 on the 10th) are complete;
    // the 10th's CPT 15:00 / 18:00 windows opened earlier → skipped
    const { daily } = summarizeForHistory([first, u({ created_at: "2026-12-10 11:00", cpt_at: "2026-12-10 15:00" })], DATA);
    const keys = daily.filter((r) => r.cpt_window !== "BACKLOG").map((r) => `${r.cpt_date} ${r.cpt_window}`);
    expect(keys).toEqual(["2026-12-10 CPT22"]);
  });

  it("each package counts once: categories joined, sorted", () => {
    const { daily } = summarizeForHistory([first, u({ categories: ["Pillows", "Footwear"], stage_rank: 5, rts_at: "2026-12-11 12:00" })], DATA);
    expect(daily.find((r) => r.cpt_window === "CPT15")!.category).toBe("Footwear, Pillows");
  });

  it("backlog rows for the data's date, split by age (d1 / d2 / d3+)", () => {
    const { daily } = summarizeForHistory(
      [
        first,
        u({ cpt_at: "2026-12-11 22:00", stage_rank: 2 }), // D-1 breached
        u({ cpt_at: "2026-12-10 15:00", stage_rank: 0 }), // D-2 unfulfillable
        u({ cpt_at: "2026-12-01 15:00", stage_rank: 4 }), // D-11 → d3+
        u({ cpt_at: "2026-12-11 22:00", stage_rank: 5, rts_at: "2026-12-12 09:00" }), // RTS → not backlog
      ],
      DATA,
    );
    const b = daily.filter((r) => r.cpt_window === "BACKLOG");
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ cpt_date: "2026-12-12", total: 3, breached: 2, unfulfillable: 1, backlog_d1: 1, backlog_d2: 1, backlog_d3plus: 1 });
  });
});

describe("summarizeForHistory — KPI snapshot", () => {
  it("counts the data date's rows as the dashboard does, at the data time", () => {
    const { kpi } = summarizeForHistory(
      [
        u({ created_at: "2026-12-11 20:00", cpt_at: "2026-12-12 15:00", stage_rank: 5, rts_at: "2026-12-12 10:00" }), // today met
        u({ created_at: "2026-12-12 09:00", cpt_at: "2026-12-12 15:00", stage_rank: 2 }), // today open
        u({ cpt_at: "2026-12-11 15:00", stage_rank: 3 }), // backlog breached
        u({ cpt_at: "2026-12-11 15:00", stage_rank: 0 }), // backlog unfulfillable
        u({ cpt_at: "2026-12-10 15:00", stage_rank: 5, rts_at: "2026-12-12 08:00" }), // cleared today → ignored
      ],
      DATA,
    );
    expect(kpi).toEqual([
      expect.objectContaining({
        facility_code: "WH1",
        today_total: 2,
        today_met: 1,
        today_late: 0,
        today_breached: 0,
        backlog_total: 2,
        backlog_breached: 1,
        backlog_unful: 1,
        unfulfillable: 1,
      }),
    ]);
  });
});

describe("dayPoints", () => {
  const r = (o: Partial<SeriesRow>): SeriesRow => ({
    cpt_date: "2026-12-10",
    cpt_window: "CPT15",
    facility: "WH1",
    total: 0,
    met: 0,
    late_rts: 0,
    breached: 0,
    unfulfillable: 0,
    backlog_d1: 0,
    backlog_d2: 0,
    backlog_d3plus: 0,
    ...o,
  });
  it("uses the tile formulas per day", () => {
    const [d] = dayPoints([
      r({ total: 10, met: 8, late_rts: 1, breached: 1 }),
      r({ cpt_window: "CPT18", total: 5, met: 5 }),
      r({ cpt_window: "BACKLOG", total: 4, breached: 3, unfulfillable: 1 }),
    ]);
    expect(d.todayTotal).toBe(15);
    expect(d.onTrackPct).toBeCloseTo((13 / 15) * 100);
    expect(d.overallPct).toBeCloseTo((13 / 18) * 100);
    expect(d.breached).toBe(5);
    expect(d.backlog).toBe(4);
    expect(d.complete).toBe(false);
  });
  it("no backlog capture → backlog and overall are null", () => {
    const [d] = dayPoints([r({ total: 2, met: 2 })]);
    expect(d.backlog).toBeNull();
    expect(d.overallPct).toBeNull();
  });
});
