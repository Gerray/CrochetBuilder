// Chain spaces (`StitchOp.skip`, "4 ch, skip 4"): holes in the fabric, e.g. eye holes.
import { describe, expect, it } from "vitest";
import { buildGraph, isFabricNode, type StitchGraph } from "./graph.js";
import { buildModel } from "./model.js";
import { parseRowText, renderRow } from "./notation.js";
import { StitchOpSchema, usesFormatV2, type Op, type PartContent, type Row, type StitchOp } from "./schema.js";
import { computeRowStitches } from "./stitch-count.js";
import { toTellmeCrochetDraft } from "./tellmecrochet.js";
import { validate } from "./validate.js";

const st = (code: "CH" | "SC" | "INC" | "DEC" | "MR", count = 1, extra: Partial<Op> = {}): Op => ({ kind: "stitch", code, count, ...extra }) as Op;
const rep = (times: number, ops: Op[]): Op => ({ kind: "repeat", times, ops });
const round = (id: string, ops: Op[], t: number): Row => ({ id, type: "round", ops, stitchCountTarget: t });
const space = (chains: number, skip: number): Op => st("CH", chains, { skip });

/** A ball of 24 stitches around with a hole of 4 stitches in round 6. */
function ballWithHole(): PartContent {
  const rows: Row[] = [
    round("r1", [st("MR"), st("SC", 6)], 6),
    round("r2", [st("INC", 6)], 12),
    round("r3", [rep(6, [st("SC"), st("INC")])], 18),
    round("r4", [rep(6, [st("SC", 2), st("INC")])], 24),
    round("r5", [st("SC", 24)], 24),
    round("r6", [st("SC", 10), space(4, 4), st("SC", 10)], 24),
    round("r7", [st("SC", 24)], 24),
    round("r8", [st("SC", 24)], 24),
    round("r9", [rep(6, [st("SC", 2), st("DEC")])], 18),
    round("r10", [rep(6, [st("SC"), st("DEC")])], 12),
    round("r11", [st("DEC", 6)], 6),
  ];
  return { schemaVersion: 2, finish: "gather", stuffing: "none", rows };
}

const rowIds = (g: StitchGraph, rowId: string) => g.nodes.filter((n) => n.rowId === rowId && isFabricNode(n)).map((n) => n.id);

/** Edges of the surface used by exactly one triangle (the rim of holes and openings). */
function boundaryEdges(g: StitchGraph): [number, number][] {
  const count = new Map<string, number>();
  const t = g.triangles;
  for (let i = 0; i < t.length; i += 3) {
    for (const [a, b] of [
      [t[i]!, t[i + 1]!],
      [t[i + 1]!, t[i + 2]!],
      [t[i + 2]!, t[i]!],
    ] as const) {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  return [...count].filter(([, n]) => n === 1).map(([k]) => k.split(",").map(Number) as [number, number]);
}

describe("format: chain space", () => {
  it("is `skip` on a chain op, format v2", () => {
    expect(StitchOpSchema.parse({ kind: "stitch", code: "CH", count: 4, skip: 4 }).skip).toBe(4);
    expect(StitchOpSchema.safeParse({ kind: "stitch", code: "CH", count: 4, skip: 0 }).success).toBe(false);
    expect(usesFormatV2({ rows: [round("r", [space(4, 4)], 4)] })).toBe(true);
    expect(usesFormatV2({ rows: [round("r", [st("CH", 4)], 0)] })).toBe(false);
  });

  it("counts its chains as stitches and consumes the skipped stitches", () => {
    const content = ballWithHole();
    expect(computeRowStitches(content.rows[5]!)).toBe(24);
    expect(validate(content)).toEqual([]);
    // Skipping more than there is: the row overflows its previous round.
    const over = { ...content, rows: content.rows.map((r) => (r.id === "r6" ? round("r6", [st("SC", 10), space(4, 6), st("SC", 10)], 24) : r)) };
    expect(validate(over).map((f) => f.code)).toContain("CONSUMES_OVERFLOW");
  });

  it("is only valid on chains, outside groups and joins", () => {
    const bad = (ops: Op[]) => validate({ schemaVersion: 2, rows: [round("r1", [st("MR"), st("SC", 6)], 6), round("r2", ops, 6)] }).map((f) => f.code);
    expect(bad([st("SC", 2, { skip: 2 }), st("SC", 4)])).toContain("INVALID_SKIP");
    expect(bad([{ kind: "group", ops: [space(2, 1) as StitchOp] }, st("SC", 5)])).toContain("INVALID_SKIP");
    expect(bad([st("CH", 2, { skip: 2, from: { part: "x" } }), st("SC", 4)])).toContain("INVALID_SKIP");
    expect(bad([st("SC", 2), space(2, 2), st("SC", 2)])).not.toContain("INVALID_SKIP");
  });
});

describe("graph: a chain space leaves a hole", () => {
  it("builds chains without parents that offer one slot each, skipping stitches below", () => {
    const g = buildGraph(ballWithHole(), {});
    const r5 = rowIds(g, "r5");
    const r6 = rowIds(g, "r6");
    const chains = r6.slice(10, 14).map((id) => g.nodes[id]!);
    expect(chains.every((n) => n.code === "CH" && n.space && !n.lift && n.parents.length === 0)).toBe(true);
    // The stitches on either side are worked into the stitches right before and after the skip.
    expect(g.nodes[r6[9]!]!.parents).toEqual([r5[9]]);
    expect(g.nodes[r6[14]!]!.parents).toEqual([r5[14]]);
    // Nothing is worked into the skipped stitches.
    const skipped = new Set(r5.slice(10, 14));
    expect(g.nodes.some((n) => n.parents.some((p) => skipped.has(p)))).toBe(false);
    // The next round works into every chain.
    const r7 = rowIds(g, "r7");
    expect(r7.slice(10, 14).map((id) => g.nodes[id]!.parents)).toEqual(chains.map((c) => [c.id]));
    expect(g.rows.find((r) => r.rowId === "r6")!.anchorsOffered).toBe(24);
  });

  it("leaves one hole in the surface, rimmed by the skipped stitches and the chains", () => {
    const g = buildGraph(ballWithHole(), {});
    const rim = new Set(boundaryEdges(g).flat());
    const r5 = rowIds(g, "r5");
    const r6 = rowIds(g, "r6");
    for (const id of [...r5.slice(10, 14), ...r6.slice(10, 14)]) expect(rim.has(id)).toBe(true);
    // Only the hole is open: without the chain space the ball has no rim besides its poles'.
    const plain = buildGraph({ ...ballWithHole(), rows: ballWithHole().rows.map((r) => (r.id === "r6" ? round("r6", [st("SC", 24)], 24) : r)) }, {});
    const plainRim = new Set(boundaryEdges(plain).flat());
    expect([...rim].filter((id) => !plainRim.has(id)).length).toBeGreaterThanOrEqual(8);
  });

  it("stays open when relaxed: the chains stay a round above the skipped stitches", () => {
    const m = buildModel(ballWithHole(), { yarnDiameterMm: 3, hookMm: 3 }, {});
    const g = m.graph;
    const p = (i: number) => [g.positions[3 * i]!, g.positions[3 * i + 1]!, g.positions[3 * i + 2]!];
    const d = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
    const r5 = rowIds(g, "r5");
    const r6 = rowIds(g, "r6");
    const gap = d(p(r5[12]!), p(r6[12]!));
    const beside = d(p(r5[5]!), p(r6[5]!));
    expect(gap).toBeGreaterThan(0.8 * beside);
  });
});

describe("notation: chain space", () => {
  const row = round("r6", [st("SC", 10), space(4, 4), st("SC", 10)], 24);

  it("renders the skip after the chains and reads it back", () => {
    expect(renderRow(row, "de")).toBe("10 fM, 4 Lm, 4 M überspringen, 10 fM");
    expect(renderRow(row, "en_us")).toBe("10 sc, 4 ch, skip 4, 10 sc");
    for (const locale of ["de", "en_us", "en_uk"] as const) {
      const parsed = parseRowText(renderRow(row, locale), locale);
      expect(parsed.ok && parsed.ops).toEqual(row.ops);
    }
  });

  it("reads what people write for it", () => {
    for (const [text, locale] of [
      ["10 fM, 4 Lm, 4 Maschen übergehen, 10 fM", "de"],
      ["10 fM, 4 Lm, 4 überspringen, 10 fM", "de"],
      ["10 sc, ch 4, sk 4 sts, 10 sc", "en_us"],
    ] as const) {
      const parsed = parseRowText(text, locale);
      expect(parsed.ok && parsed.ops).toEqual(row.ops);
    }
    // A skip without chains before it is no chain space.
    expect(parseRowText("10 fM, 4 M überspringen", "de").ok).toBe(false);
  });
});

describe("hand-off: chain space", () => {
  it("hands a row with a chain space to TellmeCrochet as an instruction with its full text", () => {
    const content = ballWithHole();
    const { draft } = toTellmeCrochetDraft({
      schemaVersion: 2,
      title: "Ball",
      overview: {},
      parts: [{ id: "ball", name: "Ball", quantity: 1, content }],
    });
    const text = JSON.stringify(draft);
    expect(text).toContain("10 fM, 4 Lm, 4 M überspringen, 10 fM");
    expect(text).not.toContain('"skip"');
  });
});
