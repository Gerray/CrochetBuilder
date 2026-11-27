// Chain rings (`Row.ring`) and rings sewn shut (`finish: "join"`): a doughnut.
import { describe, expect, it } from "vitest";
import { composeAssembly, type AssemblyDocument } from "./assembly-scene.js";
import { assemblyLines, clockSide } from "./assembly-text.js";
import type { BuilderExport } from "./export.js";
import { buildGraph, isFabricNode, joinStrip, type StitchGraph } from "./graph.js";
import { buildModel } from "./model.js";
import { parseRowText, renderRow } from "./notation.js";
import { FinishSchema, RowSchema, usesFormatV2, type Op, type PartContent, type Row } from "./schema.js";
import { toTellmeCrochetDraft } from "./tellmecrochet.js";
import { validate } from "./validate.js";

const st = (code: "CH" | "SC" | "INC" | "DEC" | "MR", count = 1): Op => ({ kind: "stitch", code, count });
const rep = (times: number, ops: Op[]): Op => ({ kind: "repeat", times, ops });
const round = (id: string, ops: Op[], t: number, extra: Partial<Row> = {}): Row => ({ id, type: "round", ops, stitchCountTarget: t, ...extra });

/** A small doughnut: a ring of 12 chains, out to 24, round the edge, back in to 12, sewn on. */
const DONUT_ROWS: Row[] = [
  round("ring", [st("CH", 12)], 0, { ring: true }),
  round("r1", [rep(6, [st("SC"), st("INC")])], 18),
  round("r2", [rep(6, [st("SC", 2), st("INC")])], 24),
  round("r3", [st("SC", 24)], 24),
  round("r4", [st("SC", 24)], 24),
  round("r5", [rep(6, [st("SC", 2), st("DEC")])], 18),
  round("r6", [rep(6, [st("SC"), st("DEC")])], 12),
];
const DONUT: PartContent = { schemaVersion: 2, finish: "join", stuffing: "firm", rows: DONUT_ROWS };

const ids = (g: StitchGraph, rowId: string) => g.nodes.filter((n) => n.rowId === rowId && isFabricNode(n)).map((n) => n.id);
const P = (g: StitchGraph, i: number): [number, number, number] => [g.positions[3 * i]!, g.positions[3 * i + 1]!, g.positions[3 * i + 2]!];
const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

describe("format: chain ring and join finish", () => {
  it("accepts `ring` on a row and `join` as a finish, both format v2", () => {
    expect(RowSchema.parse(DONUT_ROWS[0]).ring).toBe(true);
    expect(RowSchema.safeParse({ ...DONUT_ROWS[0], ring: false }).success).toBe(false);
    expect(FinishSchema.parse("join")).toBe("join");
    expect(usesFormatV2({ rows: [DONUT_ROWS[0]!] })).toBe(true);
    expect(usesFormatV2({ rows: [{ ...DONUT_ROWS[0]!, ring: undefined }] })).toBe(false);
  });

  it("validates a doughnut cleanly; a ring needs a chain, a join needs a ring", () => {
    expect(validate(DONUT)).toEqual([]);
    const notChain = validate({ ...DONUT, rows: [round("m", [st("MR"), st("SC", 6)], 6, { ring: true })] });
    expect(notChain.map((f) => [f.rowId, f.code, f.severity])).toEqual([
      ["m", "RING_WITHOUT_CHAIN", "error"],
      ["m", "JOIN_WITHOUT_RING", "warning"],
    ]);
    const noRing = validate({ ...DONUT, rows: [{ ...DONUT_ROWS[0]!, ring: undefined }, ...DONUT_ROWS.slice(1)] });
    expect(noRing.map((f) => [f.rowId, f.code, f.severity])).toEqual([["ring", "JOIN_WITHOUT_RING", "warning"]]);
  });

  it("a round worked into a chain ring is closed, not turned, and skips no chain", () => {
    const g = buildGraph(DONUT);
    expect(g.rows[0]).toMatchObject({ kind: "chain", ring: true, closed: true });
    expect(g.rows[1]).toMatchObject({ closed: true, reversed: false });
    const chains = new Set(ids(g, "ring"));
    const used = new Set(g.nodes.filter((n) => n.rowId === "r1").flatMap((n) => n.parents));
    expect(used).toEqual(chains);
    // Without `ring` the same round is worked back along an open chain, as before.
    const open = buildGraph({ ...DONUT, finish: "open", rows: [{ ...DONUT_ROWS[0]!, ring: undefined }, ...DONUT_ROWS.slice(1)] });
    expect(open.rows[1]).toMatchObject({ closed: false, reversed: true });
  });

  it("closes the surface between the last round and the ring: every edge in two triangles, wound consistently", () => {
    const g = buildGraph(DONUT);
    const directed = new Map<string, number>();
    const t = g.triangles;
    for (let k = 0; k < t.length; k += 3) {
      for (let e = 0; e < 3; e++) {
        const key = `${t[k + e]}>${t[k + ((e + 1) % 3)]}`;
        directed.set(key, (directed.get(key) ?? 0) + 1);
      }
    }
    for (const [key, count] of directed) {
      const [a, b] = key.split(">");
      expect(count, key).toBe(1);
      expect(directed.get(`${b}>${a}`), `${key} has no twin`).toBe(1);
    }
    // Open, the last round and the ring are rims: their edges have no twin.
    const open = buildGraph({ ...DONUT, finish: "open" });
    expect(open.triangles.length).toBeLessThan(t.length);
  });

  it("the strip walks both rings at the same pace and turns against the fabric", () => {
    const strip = joinStrip([10, 11, 12, 13], [0, 1], [11, 10, 99]);
    expect(strip.length).toBe(3 * 6);
    // The fabric runs 11 → 10, so the strip runs 10 → 11.
    const edges = Array.from({ length: strip.length / 3 }, (_, k) => [strip[3 * k]!, strip[3 * k + 1]!, strip[3 * k + 2]!]);
    expect(edges.some(([a, b, c]) => (a === 10 && b === 11) || (b === 10 && c === 11) || (c === 10 && a === 11))).toBe(true);
    const flipped = joinStrip([10, 11, 12, 13], [0, 1], [10, 11, 99]);
    expect(Array.from(flipped)).not.toEqual(Array.from(strip));
  });

  it("relaxes into a ring: the last round lies on the chain ring, a hole in the middle", () => {
    const m = buildModel(DONUT);
    expect(m.finish).toBe("join");
    const g = m.graph;
    const w = g.gauge.stitchWidthMm;
    const ring = ids(g, "ring");
    const last = ids(g, "r6");
    for (const i of last) expect(Math.min(...ring.map((j) => dist(P(g, i), P(g, j))))).toBeLessThan(1.5 * w);
    const c = [0, 1, 2].map((k) => ring.reduce((s, i) => s + P(g, i)[k]!, 0) / ring.length);
    const nearest = Math.min(...g.nodes.map((n) => dist(P(g, n.id), c)));
    expect(nearest).toBeGreaterThan(0.8 * w);
    // Without a ring to sew onto it stays open.
    expect(buildModel({ ...DONUT, rows: [{ ...DONUT_ROWS[0]!, ring: undefined }, ...DONUT_ROWS.slice(1)] }).finish).toBe("open");
  });
});

describe("text: chain ring", () => {
  it("renders and reads back the ring mark", () => {
    expect(renderRow(DONUT_ROWS[0]!, "de")).toBe("12 Lm, zum Ring schließen");
    expect(renderRow(DONUT_ROWS[0]!, "en_us")).toBe("12 ch, join into a ring");
    for (const text of ["12 Lm, zum Ring schließen", "12 Lm, mit 1 Km zum Ring schliessen"]) {
      const r = parseRowText(text, "de");
      expect(r.ok && r.ring, text).toBe(true);
      expect(r.ok && r.ops).toEqual([st("CH", 12)]);
    }
    const en = parseRowText("ch 12, join with a sl st to form a ring", "en_us");
    expect(en.ok && en.ring).toBe(true);
    const plain = parseRowText("12 Lm", "de");
    expect(plain.ok && plain.ring).toBeUndefined();
  });

  it("hands the ring and the join over to TellmeCrochet as text", () => {
    const doc: BuilderExport = {
      schemaVersion: 2,
      title: "Donut",
      overview: {},
      parts: [{ id: "donut", name: "Donut", quantity: 1, content: DONUT }],
    };
    const { draft, losses } = toTellmeCrochetDraft(doc);
    const text = JSON.stringify(draft);
    expect(text).toContain("12 Lm, zum Ring schließen");
    expect(text).toContain("an den Luftmaschenring vom Anfang nähen");
    expect(losses.map((l) => l.code)).toContain("row-as-text");
    expect(losses.map((l) => l.code)).toContain("finish");
  });
});

describe("text: placements on a ring read like a clock", () => {
  it("says oben, unten, rechts on a standing ring, in the Montage text and the hand-off", () => {
    const doc: BuilderExport = {
      schemaVersion: 2,
      title: "Donut",
      overview: {},
      parts: [{ id: "donut", name: "Donut", quantity: 1, content: DONUT }],
      assembly: [
        { id: "eyes", kind: "eyes", target: "donut", row: "r1", angle: 180, spacing: 4 },
        { id: "mouth", kind: "embroidery", target: "donut", row: "r2", angle: -132, shape: "smile" },
        { id: "top", kind: "embroidery", target: "donut", row: "r2", angle: 0 },
      ],
    };
    expect(assemblyLines(doc)).toEqual([
      "Augen an Donut, zwischen Runde 2 und 3, 4 M Abstand, unten",
      "Lächeln an Donut, zwischen Runde 3 und 4, −132° (unten links)",
      "Stickerei an Donut, zwischen Runde 3 und 4, oben",
    ]);
    expect(clockSide(90)).toBe("rechts");
    const text = JSON.stringify(toTellmeCrochetDraft(doc).draft);
    expect(text).toContain("Donut: Sicherheitsaugen unten zwischen Runde 2 und 3 einsetzen");
  });
});

describe("assembly: a ring stands up", () => {
  it("turns its hole to the viewer and its face forwards", () => {
    const m = buildModel(DONUT);
    const doc: AssemblyDocument = {
      parts: [{ id: "donut", quantity: 1 }],
      assembly: [{ id: "eyes", kind: "eyes", target: "donut", row: "r1", angle: 180, spacing: 4 }],
    };
    const scene = composeAssembly(doc, [m], { faceFront: true });
    const r = scene.instances[0]!.transform.rotation;
    // Its axis (+Y in the pose) is the rotation's second column: it points along Z.
    expect(Math.abs(r[7])).toBeGreaterThan(0.9);
    expect(scene.eyes).toHaveLength(2);
    for (const e of scene.eyes) expect(e.normal[2]).toBeGreaterThan(0.5);
    // Angle 180 is the bottom: the eyes sit below the ring's centre.
    const all = Array.from({ length: m.graph.nodes.length }, (_, i) => i);
    const ys = all.map((i) => r[3] * P(m.graph, i)[0] + r[4] * P(m.graph, i)[1] + r[5] * P(m.graph, i)[2]);
    const mid = (Math.min(...ys) + Math.max(...ys)) / 2 + scene.instances[0]!.transform.translation[1];
    for (const e of scene.eyes) expect(e.position[1]).toBeLessThan(mid);
    // The eyes look outwards: they sit on the face turned to the viewer, in front of the
    // ring's middle (an inward normal would have turned the face away).
    const zs = all.map((i) => r[6] * P(m.graph, i)[0] + r[7] * P(m.graph, i)[1] + r[8] * P(m.graph, i)[2]);
    const midZ = (Math.min(...zs) + Math.max(...zs)) / 2 + scene.instances[0]!.transform.translation[2];
    for (const e of scene.eyes) expect(e.position[2]).toBeGreaterThan(midZ);
  });

  it("details look out of the ring everywhere, the steep wall of the hole included", () => {
    const m = buildModel(DONUT);
    const g = m.graph;
    const rows = ["ring", "r1", "r2", "r3", "r4", "r5"];
    const doc: AssemblyDocument = {
      parts: [{ id: "donut", quantity: 1 }],
      assembly: rows.flatMap((row) => [0, 90, 180, 270].map((angle) => ({ id: `${row}-${angle}`, kind: "embroidery" as const, target: "donut", row, angle }))),
    };
    const scene = composeAssembly(doc, [m]);
    const t = scene.instances[0]!.transform;
    const world = (p: number[]) => [0, 1, 2].map((k) => t.rotation[3 * k]! * p[0]! + t.rotation[3 * k + 1]! * p[1]! + t.rotation[3 * k + 2]! * p[2]! + t.translation[k]!);
    const pts = g.nodes.filter(isFabricNode).map((n) => world(P(g, n.id)));
    const c = [0, 1, 2].map((k) => pts.reduce((s, p) => s + p[k]!, 0) / pts.length);
    const axis = [t.rotation[1], t.rotation[4], t.rotation[7]];
    const radial = (p: number[]) => {
      const d = p.map((x, k) => x - c[k]!);
      const along = d[0]! * axis[0]! + d[1]! * axis[1]! + d[2]! * axis[2]!;
      return d.map((x, k) => x - along * axis[k]!);
    };
    const core = pts.reduce((s, p) => s + Math.hypot(...radial(p)), 0) / pts.length;
    expect(scene.marks).toHaveLength(rows.length * 4);
    for (const mk of scene.marks) {
      const r = radial(mk.position);
      const l = Math.hypot(...r);
      // From the tube's core circle to the detail: outwards.
      const corePoint = r.map((x, k) => c[k]! + (x / l) * core);
      const out = mk.position.map((x, k) => x - corePoint[k]!);
      expect(out[0]! * mk.normal[0] + out[1]! * mk.normal[1] + out[2]! * mk.normal[2], mk.placement).toBeGreaterThan(0);
    }
  });
});
