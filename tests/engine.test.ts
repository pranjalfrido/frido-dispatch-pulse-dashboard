import { describe, expect, it } from "vitest";
import { blockedPairs, rowOf, slaState, toMin } from "@/lib/classify";
import { computeUnits, cptOf, stageRank, unitsForDate, type Masters, type RawOrder } from "@/lib/engine";
import { normTime, UPLOAD_COLS, type Snapshot, type UploadCol } from "@/lib/ingest";
import { projectNextCpt } from "@/lib/projection";

/* ---------- fixtures ---------- */

const masters: Masters = {
  subBySku: new Map([["SKU-A", "Mattress Topper"]]),
  channels: new Map([
    ["SHOPIFY", { unified: "Shopify", unified2: "Shopify", descr: "B2C Order" }],
    ["AMAZON_FLEX", { unified: "Amazon", unified2: "Amazon", descr: "B2C Order" }],
    ["B2B_DIRECT", { unified: "B2B", unified2: "B2B", descr: "B2B Order" }],
    ["JUNK", { unified: "Junk", unified2: "Junk", descr: "Ignore" }],
  ]),
  facilities: new Map([
    ["WH1", { name: "Warehouse One", location: "PNQ", ftype: "Regular" }],
    ["STORE1", { name: "Store", location: "PNQ", ftype: "Frido Store" }],
  ]),
};

type Item = Partial<Record<UploadCol, string | null>>;
let seq = 0;
/** One item row with sensible defaults; override any column. */
const item = (o: Item = {}): Item => ({
  Sale_Order_Item_Code: `ITEM-${++seq}`,
  Sale_Order_Code: "ORD1",
  Channel_Name: "SHOPIFY",
  Facility: "WH1",
  Category: "Mattress",
  Item_SKU_Code: "SKU-A",
  Sale_Order_Item_Status: "FULFILLABLE",
  Shipping_Package_Code: "PKG1",
  Shipping_Package_Status_Code: "CREATED",
  Order_Created: "2026-12-10 10:00:00",
  Updated: "2026-12-10 10:30:00",
  ...o,
});
const snap = (items: Item[]): Snapshot => ({
  v: 1,
  cols: [...UPLOAD_COLS],
  rows: items.map((it) => UPLOAD_COLS.map((c) => it[c] ?? null)),
  meta: {} as Snapshot["meta"],
});
const units = (items: Item[]) => computeUnits(snap(items), masters).units;
const unit = (items: Item[], key: string) => {
  const u = units(items).find((x) => x.unit_key === key);
  if (!u) throw new Error(`unit ${key} not found`);
  return u;
};

/* ---------- stage mapping (README §1.1) ---------- */

describe("stageRank", () => {
  it.each([
    ["UNFULFILLABLE", null, 0],
    ["CREATED", null, 1],
    ["FULFILLABLE", "CREATED", 1],
    ["FULFILLABLE", "PICKING", 2],
    ["FULFILLABLE", "PICKED", 3],
    ["FULFILLABLE", "PACKED", 4],
    ["LOCATION_NOT_SERVICEABLE", null, 4],
    ["FULFILLABLE", "LOCATION_NOT_SERVICEABLE", 4],
    ["FULFILLABLE", "READY_TO_SHIP", 5],
    ["MANIFESTED", null, 6],
    ["FULFILLABLE", "MANIFESTED", 6],
    ["DISPATCHED", null, 7],
    ["DELIVERED", null, 7],
    ["FULFILLABLE", "DISPATCHED", 7],
    ["FULFILLABLE", "SHIPPED", 7],
    ["FULFILLABLE", "DELIVERED", 7],
    ["FULFILLABLE", "RETURN_EXPECTED", 7],
    ["FULFILLABLE", "RETURNED", 7],
  ] as const)("item %s / package %s → %i", (itemSt, pkgSt, rank) => {
    expect(stageRank(itemSt, pkgSt)).toBe(rank);
  });

  it("first match wins", () => {
    expect(stageRank("UNFULFILLABLE", "DISPATCHED")).toBe(0); // unfulfillable beats everything
    expect(stageRank("LOCATION_NOT_SERVICEABLE", "DISPATCHED")).toBe(4); // non-serviceable beats dispatched
    expect(stageRank("MANIFESTED", "DISPATCHED")).toBe(7); // dispatched checked before manifested
    expect(stageRank("MANIFESTED", "READY_TO_SHIP")).toBe(6); // manifested checked before RTS
  });

  it("a package's stage is its lowest item's stage", () => {
    const u = unit(
      [
        item({ Shipping_Package_Status_Code: "READY_TO_SHIP" }),
        item({ Sale_Order_Item_Status: "UNFULFILLABLE", Shipping_Package_Status_Code: "READY_TO_SHIP" }),
      ],
      "PKG1",
    );
    expect(u.stage_rank).toBe(0);
  });
});

/* ---------- CPT windows (README §1.2) ---------- */

describe("cptOf", () => {
  it.each([
    ["2026-12-10 00:00:00", "2026-12-10 15:00:00"],
    ["2026-12-10 11:59:59", "2026-12-10 15:00:00"],
    ["2026-12-10 12:00:00", "2026-12-10 18:00:00"],
    ["2026-12-10 14:59:59", "2026-12-10 18:00:00"],
    ["2026-12-10 15:00:00", "2026-12-10 22:00:00"],
    ["2026-12-10 18:59:59", "2026-12-10 22:00:00"],
    ["2026-12-10 19:00:00", "2026-12-11 15:00:00"],
    ["2026-12-10 23:59:59", "2026-12-11 15:00:00"],
    ["2026-11-30 19:00:00", "2026-12-01 15:00:00"], // month rollover
    ["2026-12-31 20:00:00", "2027-01-01 15:00:00"], // year rollover
  ])("%s → %s", (ref, cpt) => expect(cptOf(ref)).toBe(cpt));

  it("previous-day 19:00+ and same-day morning share the 15:00 CPT", () => {
    expect(cptOf("2026-12-10 19:30:00")).toBe(cptOf("2026-12-11 09:00:00"));
  });
});

/* ---------- CPT reference time ---------- */

describe("CPT reference time", () => {
  it("no package + FULFILLABLE/UNFULFILLABLE/CREATED → item Updated", () => {
    for (const st of ["FULFILLABLE", "UNFULFILLABLE", "CREATED"]) {
      const u = unit([item({ Shipping_Package_Code: null, Sale_Order_Item_Status: st, Updated: "2026-12-10 16:20:00" })], "ORD1 · no package");
      expect(u.created_at).toBe("2026-12-10 16:20");
      expect(u.cpt_at).toBe("2026-12-10 22:00");
      expect(u.ref_is_updated).toBe(true);
      expect(u.order_created_at).toBe("2026-12-10 10:00");
    }
  });

  it("with a package → Order_Created, even for CREATED items", () => {
    const u = unit([item({ Sale_Order_Item_Status: "CREATED", Updated: "2026-12-10 16:20:00" })], "PKG1");
    expect(u.created_at).toBe("2026-12-10 10:00");
    expect(u.cpt_at).toBe("2026-12-10 15:00");
    expect(u.ref_is_updated).toBe(false);
  });

  it("no package but another status (e.g. LOCATION_NOT_SERVICEABLE) → Order_Created", () => {
    const u = unit([item({ Shipping_Package_Code: null, Sale_Order_Item_Status: "LOCATION_NOT_SERVICEABLE" })], "ORD1 · no package");
    expect(u.created_at).toBe("2026-12-10 10:00");
    expect(u.ref_is_updated).toBe(false);
  });

  it("mixed unit: earliest reference time wins, basis only 'updated' if every item is", () => {
    const u = unit(
      [
        item({ Shipping_Package_Code: null, Sale_Order_Item_Status: "UNFULFILLABLE", Updated: "2026-12-10 16:00:00" }),
        item({ Shipping_Package_Code: null, Sale_Order_Item_Status: "LOCATION_NOT_SERVICEABLE" }),
      ],
      "ORD1 · no package",
    );
    expect(u.created_at).toBe("2026-12-10 10:00");
    expect(u.ref_is_updated).toBe(false);
  });
});

/* ---------- de-duplication & grouping ---------- */

describe("de-duplication", () => {
  it("latest Updated row of an item wins", () => {
    const rows = [
      item({ Sale_Order_Item_Code: "X-1", Shipping_Package_Status_Code: "PACKED", Updated: "2026-12-10 11:00:00" }),
      item({ Sale_Order_Item_Code: "X-1", Shipping_Package_Status_Code: "READY_TO_SHIP", Updated: "2026-12-10 12:00:00", Invoice_Created: "2026-12-10 11:55:00" }),
    ];
    for (const order of [rows, [...rows].reverse()]) {
      const u = unit(order, "PKG1");
      expect(u.items).toBe(1);
      expect(u.stage_rank).toBe(5);
    }
  });

  it("the same item code in two different orders is two items (B2B codes repeat across orders)", () => {
    const us = units([
      item({ Sale_Order_Item_Code: "FR-TNP-CB1-0", Sale_Order_Code: "AMPL/1", Shipping_Package_Code: null }),
      item({ Sale_Order_Item_Code: "FR-TNP-CB1-0", Sale_Order_Code: "AMPL/2", Shipping_Package_Code: null }),
      item({ Sale_Order_Item_Code: "FR-TNP-CB1-1", Sale_Order_Code: "AMPL/2", Shipping_Package_Code: null }),
    ]);
    expect(us.map((u) => [u.unit_key, u.items]).sort()).toEqual([
      ["AMPL/1 · no package", 1],
      ["AMPL/2 · no package", 2],
    ]);
  });

  it("data last updated = max Updated over all rows", () => {
    const c = computeUnits(snap([item({ Updated: "2026-12-10 09:00:00" }), item({ Updated: "2026-12-10 13:45:10", Sale_Order_Item_Status: "CANCELLED" })]), masters);
    expect(c.dataUpdatedAt).toBe("2026-12-10 13:45");
  });
});

describe("no-package grouping", () => {
  it("items without a package group per order; packaged items stay separate", () => {
    const us = units([
      item({ Shipping_Package_Code: null }),
      item({ Shipping_Package_Code: "  " }),
      item({ Shipping_Package_Code: "PKG9" }),
      item({ Sale_Order_Code: "ORD2", Shipping_Package_Code: null }),
    ]);
    const keys = us.map((u) => u.unit_key).sort();
    expect(keys).toEqual(["ORD1 · no package", "ORD2 · no package", "PKG9"]);
    expect(us.find((u) => u.unit_key === "ORD1 · no package")!.items).toBe(2);
  });
});

/* ---------- scope rules (README §2) ---------- */

describe("scope", () => {
  it("drops ignored statuses, excluded categories, non-Regular facilities, Ignore channels", () => {
    const us = units([
      item({ Sale_Order_Item_Status: "CANCELLED", Shipping_Package_Code: "P-cancel" }),
      item({ Sale_Order_Item_Status: "ALTERNATE_ACCEPTED", Shipping_Package_Code: "P-alt" }),
      item({ Category: "sample", Shipping_Package_Code: "P-sample" }),
      item({ Category: " Packaging ", Shipping_Package_Code: "P-pack" }),
      item({ Facility: "STORE1", Shipping_Package_Code: "P-store" }),
      item({ Facility: "UNKNOWN", Shipping_Package_Code: "P-unknown-fac" }),
      item({ Channel_Name: "JUNK", Shipping_Package_Code: "P-junk" }),
      item({ Shipping_Package_Code: "P-keep" }),
    ]);
    expect(us.map((u) => u.unit_key)).toEqual(["P-keep"]);
  });

  it("channel groups", () => {
    const g = (ch: string) => unit([item({ Channel_Name: ch, Shipping_Package_Code: ch })], ch).channel_group;
    expect(g("SHOPIFY")).toBe("D2C");
    expect(g("AMAZON_FLEX")).toBe("MP");
    expect(g("B2B_DIRECT")).toBe("B2B");
    expect(g("NOT_IN_MASTER")).toBe("Unmapped");
  });

  it("sub-category from master, else row value, else Unmapped", () => {
    expect(unit([item()], "PKG1").sub_categories).toEqual(["Mattress Topper"]);
    expect(unit([item({ Item_SKU_Code: "SKU-Z", Sub_category: "Neck Pillow" })], "PKG1").sub_categories).toEqual(["Neck Pillow"]);
    expect(unit([item({ Item_SKU_Code: "SKU-Z" })], "PKG1").sub_categories).toEqual(["Unmapped"]);
  });
});

/* ---------- SLA status (README §1.3) ---------- */

describe("slaState", () => {
  const cpt = "2026-12-10 15:00";
  const at = (s: string) => toMin(s);
  const o = (stage: number, rts: string | null = null): Pick<RawOrder, "cpt_at" | "rts_at" | "stage_rank"> => ({ cpt_at: cpt, rts_at: rts, stage_rank: stage });
  const now = at("2026-12-10 16:00");

  it("Met when RTS exactly at the CPT minute", () => expect(slaState(o(5, "2026-12-10 15:00"), now, now).state).toBe("Met"));
  it("Late RTS one minute after", () => expect(slaState(o(6, "2026-12-10 15:01"), now, now)).toEqual({ state: "Late RTS", minsLate: 1 }));
  it("Met when RTS-stage but no RTS time recorded", () => expect(slaState(o(7, null), now, now).state).toBe("Met"));
  it("Unfulfillable regardless of CPT", () => {
    expect(slaState(o(0), at("2026-12-10 10:00"), now).state).toBe("Unfulfillable");
    expect(slaState(o(0), now, now)).toEqual({ state: "Unfulfillable", minsLate: 60 });
  });
  it("Breached when CPT passed before data last updated", () =>
    expect(slaState(o(2), now, at("2026-12-10 15:30"))).toEqual({ state: "Breached", minsLate: 60 }));
  it("Unverified when CPT passed after data last updated (CPT == data time is not yet confirmed)", () => {
    expect(slaState(o(2), now, at("2026-12-10 14:00")).state).toBe("Unverified");
    expect(slaState(o(2), now, at(cpt)).state).toBe("Unverified");
  });
  it("At risk within 60 min (inclusive), Open beyond", () => {
    expect(slaState(o(3), at("2026-12-10 14:00"), 0).state).toBe("At risk");
    expect(slaState(o(3), at("2026-12-10 15:00"), 0).state).toBe("At risk");
    expect(slaState(o(3), at("2026-12-10 13:59"), 0).state).toBe("Open");
  });
});

/* ---------- matrix rows & date filter ---------- */

describe("rows and date filter", () => {
  const mk = (created: string, stage: number, rts: string | null = null): RawOrder =>
    ({ unit_key: created + stage, created_at: created, cpt_at: cptOf(created + ":00").slice(0, 16), stage_rank: stage, rts_at: rts }) as RawOrder;
  const d = "2026-12-11";
  const tonight = mk("2026-12-11 19:30", 1); // future TAT (due 12th)
  const lastNight = mk("2026-12-10 20:00", 1); // CPT 15:00 on the 11th
  const oldOpen = mk("2026-12-09 10:00", 2); // backlog
  const oldDone = mk("2026-12-09 10:00", 5, "2026-12-10 09:00"); // backlog, RTS before the day → hidden
  const oldCleared = mk("2026-12-08 10:00", 5, "2026-12-11 09:30"); // backlog, RTS on the day → CLEARED
  const noon = mk("2026-12-11 13:00", 1);

  it("rowOf", () => {
    expect(rowOf(tonight, d)).toBe("FUTURE");
    expect(rowOf(lastNight, d)).toBe("CPT15");
    expect(rowOf(noon, d)).toBe("CPT18");
    expect(rowOf(oldOpen, d)).toBe("BACKLOG");
    expect(rowOf(oldCleared, d)).toBe("CLEARED");
  });
  it("unitsForDate keeps the day's CPTs, tonight's future TAT, open backlog and backlog cleared that day", () => {
    expect(unitsForDate([tonight, lastNight, oldOpen, oldDone, oldCleared, noon], d)).toEqual([tonight, lastNight, oldOpen, oldCleared, noon]);
  });
});

describe("time in stage and blocked SKUs", () => {
  it("stage_updated_at = latest Updated among the lowest-stage items", () => {
    const u = unit(
      [
        item({ Shipping_Package_Status_Code: "PICKING", Updated: "2026-12-10 11:00:00" }),
        item({ Shipping_Package_Status_Code: "PICKING", Updated: "2026-12-10 12:30:00" }),
        item({ Shipping_Package_Status_Code: "PACKED", Updated: "2026-12-10 13:00:00" }), // higher stage: ignored
      ],
      "PKG1",
    );
    expect(u.stage_rank).toBe(2);
    expect(u.stage_updated_at).toBe("2026-12-10 12:30");
  });
  it("a lower stage resets the time even if it was updated earlier", () => {
    const u = unit(
      [
        item({ Shipping_Package_Status_Code: "PACKED", Updated: "2026-12-10 13:00:00" }),
        item({ Shipping_Package_Status_Code: "CREATED", Updated: "2026-12-10 09:00:00" }),
      ],
      "PKG1",
    );
    expect(u.stage_updated_at).toBe("2026-12-10 09:00");
  });
  it("blocked SKUs = SKUs of UNFULFILLABLE items with their sub-category", () => {
    const u = unit(
      [
        item({ Sale_Order_Item_Status: "UNFULFILLABLE", Item_SKU_Code: "SKU-A" }),
        item({ Sale_Order_Item_Status: "UNFULFILLABLE", Item_SKU_Code: "SKU-A" }),
        item({ Sale_Order_Item_Status: "UNFULFILLABLE", Item_SKU_Code: "SKU-Z" }),
        item({ Item_SKU_Code: "SKU-OK" }),
      ],
      "PKG1",
    );
    expect(u.stage_rank).toBe(0);
    expect(blockedPairs(u.blocked_skus)).toEqual([
      ["SKU-A", "Mattress Topper"],
      ["SKU-Z", "Unmapped"],
    ]);
  });
});

/* ---------- data quality ---------- */

describe("data quality", () => {
  const q = () =>
    computeUnits(
      snap([
        item({ Channel_Name: "NEW_CHANNEL", Shipping_Package_Code: "P1" }),
        item({ Channel_Name: "NEW_CHANNEL", Shipping_Package_Code: "P1" }),
        item({ Channel_Name: "NEW_CHANNEL", Shipping_Package_Code: "P2" }),
        item({ Item_SKU_Code: "SKU-NONE", Shipping_Package_Code: "P3" }),
        item({ Sale_Order_Item_Code: "1.90557E+13", Shipping_Package_Code: "P4" }),
        item({ Order_Created: null, Sale_Order_Code: "ORD-NOCREATED", Shipping_Package_Code: "P5" }),
        item({ Shipping_Package_Code: "P6", Shipping_Package_Status_Code: "READY_TO_SHIP" }),
        item({ Shipping_Package_Code: "P7", Shipping_Package_Status_Code: "READY_TO_SHIP", Invoice_Created: "2026-12-10 11:00:00" }),
        item({ Channel_Name: "NEW_CHANNEL", Facility: "STORE1", Shipping_Package_Code: "P8" }), // out of scope: not counted
      ]),
      masters,
    ).quality;

  it("unmapped channels: in-scope items and distinct packages", () =>
    expect(q().unmappedChannels).toEqual([{ key: "NEW_CHANNEL", items: 3, packages: 2 }]));
  it("SKUs with no sub-category", () => expect(q().unmappedSkus).toEqual([{ key: "SKU-NONE", items: 1, packages: 1 }]));
  it("Excel-damaged codes", () => {
    expect(q().excelCodeRows).toBe(1);
    expect(q().excelCodes).toEqual(["1.90557E+13"]);
  });
  it("items missing Order_Created", () => {
    expect(q().missingCreatedRows).toBe(1);
    expect(q().missingCreatedOrders).toEqual(["ORD-NOCREATED"]);
  });
  it("RTS packages with no RTS time", () => {
    expect(q().rtsNoTimePackages).toBe(1);
    expect(q().rtsNoTimeKeys).toEqual(["P6"]);
  });
});

/* ---------- projected miss ---------- */

describe("projectNextCpt", () => {
  const date = "2026-12-12";
  const now = toMin("2026-12-12 13:00"); // next CPT 15:00 → 2 h left
  const data = now; // fresh data
  const rts = (t: string) => ({ row: "CPT15" as const, stageRank: 5, rtsAt: t });
  const pend = (k = 1) => Array.from({ length: k }, () => ({ row: "CPT15" as const, stageRank: 2, rtsAt: null }));

  it("picks the next CPT that hasn't passed and computes the miss", () => {
    // 30 RTS in (12:00, 13:00] → 30/h; 100 pending, 2 h → can do 60 → miss 40
    const rows = [...pend(100), ...Array.from({ length: 30 }, () => rts("2026-12-12 12:30")), rts("2026-12-12 12:00")];
    const p = projectNextCpt(rows, date, now, data)!;
    expect(p.cptKey).toBe("CPT15");
    expect(p.pending).toBe(100);
    expect(p.ratePerHour).toBe(30);
    expect(p.hoursLeft).toBe(2);
    expect(p.requiredPerHour).toBe(50);
    expect(p.projectedMiss).toBe(40);
    expect(p.status).toBe("Will miss");
  });
  it("Tight when required is 80–100% of the current rate, On track below", () => {
    const fast = (k: number) => Array.from({ length: k }, () => rts("2026-12-12 12:40"));
    expect(projectNextCpt([...pend(90), ...fast(50)], date, now, data)!.status).toBe("Tight"); // 45/h vs 50/h
    expect(projectNextCpt([...pend(40), ...fast(50)], date, now, data)!.status).toBe("On track"); // 20/h vs 50/h
  });
  it("with stale data, time left is counted from the data time (pending is as of then)", () => {
    // data 11:00, now 13:00: 4 h from data to CPT 15:00 at 30/h → 120 capacity ≥ 100 pending
    const old = toMin("2026-12-12 11:00");
    const rows = [...pend(100), ...Array.from({ length: 30 }, () => rts("2026-12-12 10:30"))];
    const p = projectNextCpt(rows, date, now, old)!;
    expect(p.hoursLeft).toBe(4);
    expect(p.projectedMiss).toBe(0);
    expect(p.status).toBe("Tight"); // 25/h needed vs 30/h
  });
  it("excludes unfulfillable and other rows from pending", () => {
    const rows = [{ row: "CPT15" as const, stageRank: 0, rtsAt: null }, { row: "CPT18" as const, stageRank: 2, rtsAt: null }];
    expect(projectNextCpt(rows, date, now, data)!.pending).toBe(0);
  });
  it("moves to the next CPT once one passes; null after 22:00", () => {
    expect(projectNextCpt([], date, toMin("2026-12-12 15:00"), data)!.cptKey).toBe("CPT18");
    expect(projectNextCpt([], date, toMin("2026-12-12 22:00"), data)).toBeNull();
  });
});

/* ---------- upload date parsing ---------- */

describe("normTime", () => {
  it.each([
    ["2026-11-27 15:16:35", "2026-11-27 15:16:35"],
    ["27/11/2026 15:16:35", "2026-11-27 15:16:35"],
    ["27-Nov-2026 03:16:35 PM", "2026-11-27 15:16:35"],
    ["27-Nov-2026 12:05 AM", "2026-11-27 00:05:00"],
    ["2026-11-27T09:46:35Z", "2026-11-27 15:16:35"],
    [46353.5, "2026-11-27 12:00:00"], // Excel serial date
    ["NaT", null],
    ["", null],
  ] as const)("%s → %s", (input, out) => expect(normTime(input)).toBe(out));
});
