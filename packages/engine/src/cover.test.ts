// Pulling a part over another (`cover`): a helmet or a cap over a head.
import { describe, expect, it } from "vitest";
import { placementAnchor, PlacementSchema, type Placement } from "./assembly.js";
import { applyTransform, composeAssembly, rotate, type AssemblyDocument } from "./assembly-scene.js";
import { assemblyLines } from "./assembly-text.js";
import { validateExport, type BuilderExport } from "./export.js";
import { isFabricNode, type StitchGraph } from "./graph.js";
import { buildModel } from "./model.js";
import type { Finish, Op, PartContent, Row } from "./schema.js";
import { describePlacement } from "./tellmecrochet.js";

const st = (code: "MR" | "SC" | "INC" | "DEC", count = 1): Op => ({ kind: "stitch", code, count });
const rep = (times: number, ops: Op[]): Op => ({ kind: "repeat", times, ops });
const round = (id: string, ops: Op[], t: number): Row => ({ id, type: "round", ops, stitchCountTarget: t });
const grow = (prefix: string, to: number): Row[] => {
  const rows = [round(`${prefix}1`, [st("MR"), st("SC", 6)], 6), round(`${prefix}2`, [st("INC", 6)], 12)];
  for (let n = 12; n < to; n += 6) rows.push(round(`${prefix}${rows.length + 1}`, [rep(6, [st("SC", n / 6 - 1), st("INC")])], n + 6));
  return rows;
};
const even = (prefix: string, from: number, count: number, n: number): Row[] =>
  Array.from({ length: count }, (_, i) => round(`${prefix}${from + i}`, [st("SC", n)], n));

/** A head worked from the crown: out to 30, eight even rounds, closed. */
function head(): PartContent {
  const rows = [...grow("k", 30), ...even("k", 6, 8, 30)];
  for (const n of [30, 24, 18, 12]) rows.push(round(`k${rows.length + 1}`, n === 12 ? [st("DEC", 6)] : [rep(6, [st("SC", n / 6 - 2), st("DEC")])], n - 6));
  return { schemaVersion: 2, finish: "gather", stuffing: "firm", rows };
}
/** A helmet: a cup out to 36 with five even rounds, left open. */
function helmet(finish: Finish = "open"): PartContent {
  return { schemaVersion: 2, finish, stuffing: "none", rows: [...grow("h", 36), ...even("h", 7, 5, 36)] };
}

const doc = (placement: Partial<Placement> = {}, helmetFinish: Finish = "open"): BuilderExport => ({
  schemaVersion: 2,
  title: "Helm",
  overview: {},
  parts: [
    { id: "kopf", name: "Kopf", quantity: 1, content: head() },
    { id: "helm", name: "Helm", quantity: 1, content: helmet(helmetFinish) },
  ],
  assembly: [{ id: "helm-auf", kind: "cover", part: "helm", target: "kopf", row: "k9", angle: 0, ...placement }],
});

const HEAD = buildModel(head());
const HELMET = buildModel(helmet());

type V3 = [number, number, number];
const P = (g: StitchGraph, i: number): V3 => [g.positions[3 * i]!, g.positions[3 * i + 1]!, g.positions[3 * i + 2]!];
const ids = (g: StitchGraph, rowId: string) => g.nodes.filter((n) => n.rowId === rowId && isFabricNode(n)).map((n) => n.id);
const centroid = (g: StitchGraph, rowId: string): V3 => {
  const list = ids(g, rowId);
  const c: V3 = [0, 0, 0];
  for (const id of list) for (let k = 0; k < 3; k++) c[k] = c[k]! + P(g, id)[k]! / list.length;
  return c;
};
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const horizontal = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[2]);
  return [a[0] / l, 0, a[2] / l];
};

/** Centroid of a row as drawn: transformed, plus the drape offsets. */
function drawnCentroid(t: Parameters<typeof applyTransform>[0], drape: Float32Array | undefined, g: StitchGraph, rowId: string): V3 {
  const list = ids(g, rowId);
  const c: V3 = [0, 0, 0];
  for (const id of list) {
    const p = applyTransform(t, P(g, id));
    for (let k = 0; k < 3; k++) c[k] = c[k]! + (p[k]! + (drape ? drape[3 * id + k]! : 0)) / list.length;
  }
  return c;
}

function scene(placement: Partial<Placement> = {}) {
  const d = doc(placement);
  return composeAssembly(d as AssemblyDocument, [HEAD, HELMET]);
}

describe("format: cover", () => {
  it("is a placement kind that names the part pulled over", () => {
    expect(PlacementSchema.parse({ id: "a", kind: "cover", part: "helm", target: "kopf", row: "k9", angle: 0 }).kind).toBe("cover");
  });

  it("warns when the covering part is not open or not named", () => {
    expect(validateExport(doc()).filter((f) => f.placementId === "helm-auf")).toEqual([]);
    expect(validateExport(doc({}, "gather")).map((f) => f.code)).toContain("COVER_NOT_OPEN");
    const { part: _part, ...noPart } = doc().assembly![0]!;
    expect(validateExport({ ...doc(), assembly: [noPart as Placement] }).map((f) => f.code)).toContain("ATTACH_WITHOUT_PART");
  });
});

describe("assembly: a part pulled over another", () => {
  it("keeps the target's axis, its rim round the target between the row and the next", () => {
    const s = scene();
    expect(s.findings).toEqual([]);
    const cover = s.instances.find((i) => i.part === 1)!;
    expect(cover.placed).toBe(true);
    const t = cover.transform;
    const axis = rotate(t.rotation, [0, 1, 0]);
    expect(axis[1]).toBeCloseTo(1, 6);
    const rim = applyTransform(t, centroid(HELMET.graph, "h11"));
    const between = centroid(HEAD.graph, "k9").map((v, k) => (v + centroid(HEAD.graph, "k10")[k]!) / 2) as V3;
    expect(dist(rim, between)).toBeLessThan(0.01);
    // Its first round lies over the head's start (the crown), beyond the rim.
    const crown = applyTransform(t, centroid(HELMET.graph, "h1"));
    expect(crown[1]).toBeLessThan(rim[1]);
    expect(crown[1]).toBeLessThan(centroid(HEAD.graph, "k3")[1]);
  });

  it("turns so that its front faces the target's angle", () => {
    for (const angle of [0, 90, -60]) {
      const t = scene({ angle }).instances.find((i) => i.part === 1)!.transform;
      const last = ids(HELMET.graph, "h11");
      const c = centroid(HELMET.graph, "h11");
      const first = P(HELMET.graph, last[0]!);
      // The helmet's front: opposite its last round's start.
      const front = rotate(t.rotation, horizontal([c[0] - first[0], 0, c[2] - first[2]]));
      const a = placementAnchor(HEAD.graph, "k9", angle)!;
      const k9 = centroid(HEAD.graph, "k9");
      const want = horizontal([a.point[0] - k9[0], 0, a.point[2] - k9[2]]);
      expect(front[0] * want[0] + front[2] * want[2]).toBeGreaterThan(Math.cos((10 * Math.PI) / 180));
    }
  });

  it("moves with its target when the target is sewn on", () => {
    const body: PartContent = { schemaVersion: 2, finish: "open", stuffing: "firm", rows: [...grow("b", 24), ...even("b", 5, 4, 24)] };
    const d: AssemblyDocument = {
      parts: [{ id: "koerper", quantity: 1 }, { id: "kopf", quantity: 1 }, { id: "helm", quantity: 1 }],
      assembly: [
        { id: "kopf-an", kind: "attach", part: "kopf", target: "koerper", row: "b8", angle: 0 },
        { id: "helm-auf", kind: "cover", part: "helm", target: "kopf", row: "k9", angle: 0 },
      ],
    };
    const s = composeAssembly(d, [buildModel(body), HEAD, HELMET]);
    const headT = s.instances.find((i) => i.part === 1)!.transform;
    const helmT = s.instances.find((i) => i.part === 2)!.transform;
    // Same axis as the head (which hangs upside down on the body: worked from the crown).
    const headAxis = rotate(headT.rotation, [0, 1, 0]);
    const helmAxis = rotate(helmT.rotation, [0, 1, 0]);
    expect(headAxis[0] * helmAxis[0] + headAxis[1] * helmAxis[1] + headAxis[2] * helmAxis[2]).toBeCloseTo(1, 6);
    expect(helmAxis[1]).toBeLessThan(-0.99);
    // Its crown is on top, above the head's crown, stretched over it where it is too small.
    const helm = s.instances.find((i) => i.part === 2)!;
    const crown = drawnCentroid(helm.transform, helm.drape, HELMET.graph, "h1");
    const headCrown = applyTransform(headT, centroid(HEAD.graph, "k1"));
    expect(crown[1]).toBeGreaterThan(headCrown[1]);
  });

  it("stretches over a target that is too big for it, and only there", () => {
    const helm = scene().instances.find((i) => i.part === 1)!;
    expect(helm.drape).toBeDefined();
    // Unstretched, this helmet's crown would sink into the head's crown (it is 4 mm too shallow).
    const bare = applyTransform(helm.transform, centroid(HELMET.graph, "h1"));
    const headCrown = centroid(HEAD.graph, "k1");
    expect(bare[1]).toBeGreaterThan(headCrown[1]);
    const crown = drawnCentroid(helm.transform, helm.drape, HELMET.graph, "h1");
    expect(crown[1]).toBeLessThan(headCrown[1]);
    // The rim, wider than the head, does not move.
    const rim = ids(HELMET.graph, "h11");
    const moved = Math.max(...rim.map((i) => Math.hypot(helm.drape![3 * i]!, helm.drape![3 * i + 1]!, helm.drape![3 * i + 2]!)));
    expect(moved).toBeLessThan(0.5);
  });
});

describe("text: cover", () => {
  it("says where the rim goes, in the Montage text and the hand-off", () => {
    const d = doc({ angle: 30 });
    expect(assemblyLines(d)).toEqual(["Helm über Kopf stülpen, Rand zwischen Runde 9 und 10, Vorderseite 30° (vorne rechts)"]);
    expect(describePlacement(d.assembly![0]!, d.parts)).toBe(
      "Kopf: Helm überstülpen, den Rand zwischen Runde 9 und 10 rundherum annähen, die Vorderseite vorne rechts.",
    );
    expect(assemblyLines(doc())).toEqual(["Helm über Kopf stülpen, Rand zwischen Runde 9 und 10"]);
  });
});
