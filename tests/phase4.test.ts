import { describe, expect, it } from "vitest";
import { evaluateAlerts } from "@/lib/alerts";
import { ALERT_RULES } from "@/lib/config";
import type { OrderRow } from "@/lib/types";
import { emptyFilters, fromQuery, toQuery } from "@/lib/urlState";

const D = "2026-12-12";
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
    categories: [],
    subCategories: [],
    cptAt: `${D} 15:00`,
    createdAt: `${D} 09:00`,
    rtsAt: null,
    ...o,
  }) as OrderRow;
const many = (k: number, o: Partial<OrderRow>) => Array.from({ length: k }, (_, i) => row({ code: `P${i}`, ...o }));

describe("URL state", () => {
  it("round-trips filters, tab, cell and search; drops defaults", () => {
    const v = {
      date: D,
      filters: { ...emptyFilters(), group: ["D2C"], facility: ["A & B", "C"], sub: ["Topper"] },
      tab: "stuck" as const,
      cell: { row: "BACKLOG" as const, stage: 2, age: 1, facility: "C" },
      q: " SO123 ",
    };
    const qs = toQuery(v);
    expect(qs).toBe("date=2026-12-12&group=D2C&facility=A+%26+B&facility=C&sub=Topper&tab=stuck&row=BACKLOG&stage=2&age=1&cf=C&q=SO123");
    expect(fromQuery(qs)).toEqual({ ...v, q: "SO123", tv: false });
    expect(toQuery({ ...v, tab: "breached", cell: null, q: "" }, { withDate: false })).toBe("group=D2C&facility=A+%26+B&facility=C&sub=Topper");
  });
  it("ignores junk", () => {
    const v = fromQuery("?date=12-12-2026&tab=nope&row=XX&stage=abc");
    expect(v).toEqual({ date: undefined, filters: emptyFilters(), tab: "breached", cell: null, q: "", tv: false });
    expect(toQuery({ ...fromQuery("tv=1&group=D2C"), tv: true })).toBe("group=D2C&tv=1");
  });
});

describe("evaluateAlerts", () => {
  const base = { date: D, nowIst: `${D} 13:00`, dataUpdatedAt: `${D} 12:50` };

  it("nothing outside active hours or for another date", () => {
    const orders = many(100, { stageRank: 2 });
    expect(evaluateAlerts({ ...base, nowIst: `${D} 23:30`, orders })).toEqual([]);
    expect(evaluateAlerts({ ...base, date: "2026-12-11", orders })).toEqual([]);
  });

  it("projected miss for the next CPT, keyed by window", () => {
    const orders = many(ALERT_RULES.projectedMissMin, { stageRank: 2, facility: "A" });
    const a = evaluateAlerts({ ...base, orders }, "https://x.app");
    expect(a.map((x) => x.key)).toEqual([`miss:${D}:CPT15`]);
    expect(a[0].text).toContain("A: 25 of 25 pending");
    expect(a[0].text).toContain("<https://x.app|Open dashboard>");
    expect(evaluateAlerts({ ...base, orders: orders.slice(1) })).toEqual([]); // below threshold
  });

  it("closed windows with breaches, once the data has passed the CPT", () => {
    const orders = [...many(3, { state: "Breached", facility: "A" }), row({ state: "Late RTS", stageRank: 5, rtsAt: `${D} 15:20` }), ...many(6, { state: "Met", stageRank: 5 })];
    const after = { ...base, nowIst: `${D} 16:00`, dataUpdatedAt: `${D} 15:30` };
    const a = evaluateAlerts({ ...after, orders });
    expect(a.map((x) => x.key)).toEqual([`breach:${D}:CPT15`]);
    expect(a[0].text).toContain("4 breached* of 10 (3 still not RTS, 1 late RTS)");
    // data not yet past 15:00 → window not closed per the data → no breach alert
    expect(evaluateAlerts({ ...after, dataUpdatedAt: `${D} 14:55`, orders }).filter((x) => x.kind === "breach")).toEqual([]);
  });

  it("stale data, keyed by the data time", () => {
    const a = evaluateAlerts({ ...base, nowIst: `${D} 14:00`, dataUpdatedAt: `${D} 13:00`, orders: [row({ state: "Unverified", stageRank: 5 })] });
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ key: `stale:${D} 13:00`, kind: "stale" });
    expect(a[0].text).toContain("1h 0m old");
    expect(a[0].text).toContain("1 packages are *Unverified*");
  });
});
