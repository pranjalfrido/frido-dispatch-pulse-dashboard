import { describe, expect, it } from "vitest";
import { toMin } from "@/lib/classify";
import type { OrderRow } from "@/lib/types";
import {
  backlogAge,
  backlogAgeing,
  breachBars,
  cellPct,
  facilityHeat,
  hourlyFlow,
  inStageMins,
  isStuck,
  projectByFacility,
  rollUp,
  skuShortage,
} from "@/lib/views";

const D = "2026-12-12";
/** A package row with sensible defaults (CPT 15:00 today, Created, open). */
const row = (o: Partial<OrderRow> = {}): OrderRow =>
  ({
    code: "P",
    row: "CPT15",
    state: "Open",
    stage: "Created",
    stageRank: 1,
    stageUpdatedAt: null,
    blocked: null,
    facility: "WH1",
    channel: "Shopify",
    group: "D2C",
    location: "PNQ",
    categories: ["Mattress"],
    subCategories: ["Topper"],
    cptAt: `${D} 15:00`,
    createdAt: `${D} 09:00`,
    rtsAt: null,
    ...o,
  }) as OrderRow;

describe("time in stage / stuck", () => {
  const data = toMin(`${D} 12:00`);
  it("measures to data last updated, not now", () => {
    expect(inStageMins(row({ stageUpdatedAt: `${D} 10:30` }), data)).toBe(90);
    expect(inStageMins(row({ stageUpdatedAt: null }), data)).toBeNull();
  });
  it("uses the per-stage threshold (Created 4h, Picking 2h, Picked 2h, Packed 1h), inclusive", () => {
    expect(isStuck(row({ stageRank: 1, stageUpdatedAt: `${D} 08:00` }), data)).toBe(true); // 4h
    expect(isStuck(row({ stageRank: 1, stageUpdatedAt: `${D} 08:01` }), data)).toBe(false);
    expect(isStuck(row({ stageRank: 2, stageUpdatedAt: `${D} 10:00` }), data)).toBe(true);
    expect(isStuck(row({ stageRank: 4, stageUpdatedAt: `${D} 11:00` }), data)).toBe(true);
    expect(isStuck(row({ stageRank: 4, stageUpdatedAt: `${D} 11:30` }), data)).toBe(false);
  });
  it("never flags unfulfillable or RTS+", () => {
    expect(isStuck(row({ stageRank: 0, stageUpdatedAt: "2026-12-01 00:00" }), data)).toBe(false);
    expect(isStuck(row({ stageRank: 5, stageUpdatedAt: "2026-12-01 00:00" }), data)).toBe(false);
  });
});

describe("backlog ageing", () => {
  it("buckets by days between CPT date and the selected date, last bucket open-ended", () => {
    expect(backlogAge({ cptAt: "2026-12-11 22:00" }, D)).toBe(1);
    expect(backlogAge({ cptAt: "2026-12-10 15:00" }, D)).toBe(2);
    expect(backlogAge({ cptAt: "2026-12-09 15:00" }, D)).toBe(3);
    expect(backlogAge({ cptAt: "2026-12-08 15:00" }, D)).toBe(4);
    expect(backlogAge({ cptAt: "2026-11-30 15:00" }, D)).toBe(4);
    expect(backlogAge({ cptAt: "2025-12-31 15:00" }, "2026-01-01")).toBe(1); // year rollover
  });
  it("counts only backlog rows", () => {
    const rows = [
      row({ row: "BACKLOG", cptAt: "2026-12-11 15:00" }),
      row({ row: "BACKLOG", cptAt: "2026-12-11 22:00" }),
      row({ row: "BACKLOG", cptAt: "2026-12-01 15:00" }),
      row({ row: "CPT15" }),
    ];
    expect(backlogAgeing(rows, D)).toEqual([2, 0, 0, 1]);
  });
});

describe("projectByFacility", () => {
  const now = toMin(`${D} 13:00`);
  it("projects each facility, drops ones with nothing pending, sorts by miss", () => {
    const rts = (f: string, k: number) => Array.from({ length: k }, () => row({ facility: f, stageRank: 5, rtsAt: `${D} 12:30`, row: "CPT15" }));
    const pend = (f: string, k: number) => Array.from({ length: k }, () => row({ facility: f, stageRank: 2 }));
    const cleared = Array.from({ length: 10 }, () => row({ facility: "B", stageRank: 5, rtsAt: `${D} 12:40`, row: "CLEARED" }));
    const out = projectByFacility([...pend("A", 50), ...rts("A", 10), ...pend("B", 30), ...cleared, ...rts("C", 5)], D, now, now);
    expect(out.map((f) => f.facility)).toEqual(["A", "B"]); // C has nothing pending
    expect(out[0]).toMatchObject({ pending: 50, ratePerHour: 10, projectedMiss: 30, status: "Will miss" }); // 2h × 10/h = 20
    expect(out[1]).toMatchObject({ pending: 30, ratePerHour: 10, projectedMiss: 10 }); // cleared backlog counts in the rate
  });
});

describe("rollUp", () => {
  it("sums facility misses instead of pooling rates; worst status wins", () => {
    const now = toMin(`${D} 13:00`);
    const rts = (f: string, k: number) => Array.from({ length: k }, () => row({ facility: f, stageRank: 5, rtsAt: `${D} 12:30` }));
    const pend = (f: string, k: number) => Array.from({ length: k }, () => row({ facility: f, stageRank: 2 }));
    // A: 50 pending, 0/h → misses 50. B: 10 pending, 100/h → fine. Pooled would say 60 vs 200 capacity → 0.
    const fs = projectByFacility([...pend("A", 50), ...pend("B", 10), ...rts("B", 100)], D, now, now);
    expect(rollUp(fs)).toEqual({ miss: 50, status: "Will miss", willMiss: 1, tight: 0, facilities: 2 });
  });
});

describe("skuShortage", () => {
  it("one row per SKU × facility; oldest CPT; channels; sorted by blocked packages", () => {
    const u = (f: string, cpt: string, ch: string, blocked: [string, string][]) =>
      row({ stageRank: 0, state: "Unfulfillable", facility: f, cptAt: cpt, channel: ch, blocked });
    const out = skuShortage([
      u("WH1", `${D} 15:00`, "Shopify", [["SKU-A", "Topper"], ["SKU-B", "Pillow"]]),
      u("WH1", "2026-12-10 18:00", "Amazon", [["SKU-A", "Topper"]]),
      u("WH2", `${D} 15:00`, "Shopify", [["SKU-A", "Topper"]]),
      row({ stageRank: 2, blocked: null }),
    ]);
    expect(out).toEqual([
      { sku: "SKU-A", subCategory: "Topper", facility: "WH1", packages: 2, oldestCpt: "2026-12-10 18:00", channels: ["Amazon", "Shopify"] },
      { sku: "SKU-A", subCategory: "Topper", facility: "WH2", packages: 1, oldestCpt: `${D} 15:00`, channels: ["Shopify"] },
      { sku: "SKU-B", subCategory: "Pillow", facility: "WH1", packages: 1, oldestCpt: `${D} 15:00`, channels: ["Shopify"] },
    ]);
  });
});

describe("facilityHeat", () => {
  it("per facility × row counts, % met and the overall incl. backlog", () => {
    const out = facilityHeat([
      row({ row: "CPT15", state: "Met", stageRank: 5 }),
      row({ row: "CPT15", state: "Met", stageRank: 6 }),
      row({ row: "CPT15", state: "Late RTS", stageRank: 5 }),
      row({ row: "CPT15", state: "Open", stageRank: 2 }),
      row({ row: "BACKLOG", state: "Breached", stageRank: 3 }),
      row({ row: "BACKLOG", state: "Unfulfillable", stageRank: 0 }),
      row({ row: "FUTURE", state: "Open" }), // not a heatmap column
      row({ row: "CPT18", state: "Open", facility: "WH2" }),
    ]);
    expect(out.map((f) => f.facility)).toEqual(["WH1", "WH2"]);
    const wh1 = out[0];
    expect(wh1.cells.CPT15).toEqual({ total: 4, met: 2, late: 1, breached: 0, pending: 1 });
    expect(cellPct(wh1.cells.CPT15)).toBeCloseTo(66.67, 1);
    expect(wh1.cells.BACKLOG.pending).toBe(2);
    expect([wh1.overallNum, wh1.overallDen]).toEqual([2, 4]); // 2 ÷ (3 resolved today + 1 backlog breach)
    expect(cellPct(out[1].cells.CPT18)).toBeNull(); // nothing resolved yet → "—"
  });
});

describe("breachBars", () => {
  it("splits pending / late RTS, volume excludes future TAT, sorted by breaches", () => {
    const out = breachBars(
      [
        row({ channel: "Shopify", state: "Breached" }),
        row({ channel: "Shopify", state: "Late RTS" }),
        row({ channel: "Shopify", state: "Met" }),
        row({ channel: "Shopify", state: "Open", row: "FUTURE" }),
        row({ channel: "Amazon", state: "Breached", row: "BACKLOG" }),
        row({ channel: "Amazon", state: "Met" }),
        row({ channel: "Myntra", state: "Met" }), // no breaches → not listed
      ],
      "channel",
    );
    expect(out).toEqual([
      { key: "Shopify", pending: 1, late: 1, volume: 3 },
      { key: "Amazon", pending: 1, late: 0, volume: 2 },
    ]);
  });
  it("multi-category packages count under each category", () => {
    const out = breachBars([row({ categories: ["A", "B"], state: "Breached" })], "category");
    expect(out.map((b) => b.key)).toEqual(["A", "B"]);
  });
});

describe("hourlyFlow", () => {
  it("in by CPT reference hour on the date, RTS by RTS hour on the date", () => {
    const f = hourlyFlow(
      [
        row({ createdAt: `${D} 09:15`, rtsAt: `${D} 11:05` }),
        row({ createdAt: `${D} 09:59`, rtsAt: null }),
        row({ createdAt: "2026-12-11 20:00", rtsAt: `${D} 10:00` }), // yesterday's order, RTS today
        row({ createdAt: "2026-12-08 10:00", rtsAt: `${D} 10:30`, row: "CLEARED" }),
      ],
      D,
    );
    expect(f.inflow[9]).toBe(2);
    expect(f.inflow.reduce((a, b) => a + b)).toBe(2);
    expect(f.rts[10]).toBe(2);
    expect(f.rts[11]).toBe(1);
  });
});
