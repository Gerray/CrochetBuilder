/**
 * The amigurumi stitch mesh, checked by measures and topology: well-formed arrays, the V of
 * every stitch code, how close neighbouring stitches lie, that nothing is see-through (rays
 * from outside hit yarn or body), the closed body under the yarn, the vertex budget.
 */
import { describe, it, expect } from "vitest";
import { buildGraph, type StitchGraph } from "./graph.js";
import { relax } from "./relax.js";
import { isFlatPiece, toMesh, type MeshData } from "./mesh.js";
import {
  STITCH_LOOK,
  STITCH_VERTEX_BUDGET,
  stitchDetail,
  stitchMeshSize,
  stitchYarn,
  type StitchClosing,
  type V3,
  type YarnGrain,
  type YarnGrainKind,
  type YarnLoop,
  type YarnPiece,
} from "./stitch-mesh.js";
import type { Op, PartContent, Row, StitchCode } from "./schema.js";

const st = (code: StitchCode, count = 1): Op => ({ kind: "stitch", code, count });
const rep = (times: number, ops: Op[]): Op => ({ kind: "repeat", times, ops });
const row = (id: string, ops: Op[], t: number, type: "row" | "round" = "round"): Row => ({
  id,
  type,
  ops,
  stitchCountTarget: t,
});
const SPHERE: PartContent = {
  schemaVersion: 1,
  rows: [
    row("r1", [st("MR"), st("SC", 6)], 6),
    row("r2", [st("INC", 6)], 12),
    row("r3", [rep(6, [st("SC"), st("INC")])], 18),
    row("r4", [rep(6, [st("SC", 2), st("INC")])], 24),
    row("r5", [st("SC", 24)], 24),
    row("r6", [rep(6, [st("SC", 2), st("DEC")])], 18),
    row("r7", [rep(6, [st("SC"), st("DEC")])], 12),
    row("r8", [st("DEC", 6)], 6),
  ],
};
/** Flat piece with every code: foundation chain, turning chains, SC, HDC, DC, TR, DTR, SL_ST, INC, DEC, INVDEC, BOBBLE, PICOT. */
const SAMPLER: PartContent = {
  schemaVersion: 2,
  rows: [
    row("f", [st("CH", 9)], 0, "row"),
    row("1", [st("SC", 8)], 8, "row"),
    row("2", [st("CH", 2), st("HDC", 2), st("DC", 2), st("TR", 2), st("DTR", 2)], 8, "row"),
    row("3", [st("CH"), st("SL_ST", 2), st("INC"), st("SC"), st("DEC"), st("INVDEC")], 7, "row"),
    row("4", [st("CH"), st("SC", 3), st("BOBBLE"), st("SC", 3), st("PICOT")], 7, "row"),
  ],
};

const sphere = relax(buildGraph(SPHERE));
const sampler = relax(buildGraph(SAMPLER));

const P = (g: StitchGraph, i: number): V3 => [g.positions[3 * i]!, g.positions[3 * i + 1]!, g.positions[3 * i + 2]!];
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const node = (g: StitchGraph, rowId: string, code: StitchCode) => g.nodes.find((n) => n.rowId === rowId && n.code === code)!;
const normalOf = (normals: Float32Array, i: number): V3 => [normals[3 * i]!, normals[3 * i + 1]!, normals[3 * i + 2]!];

function expectWellFormed(m: { positions: Float32Array; normals: Float32Array; indices: Uint32Array; nodeIndex: Uint32Array }, g: StitchGraph) {
  const verts = m.positions.length / 3;
  expect(m.normals.length).toBe(m.positions.length);
  expect(m.nodeIndex.length).toBe(verts);
  expect(m.indices.length % 3).toBe(0);
  expect(verts).toBeGreaterThan(0);
  // Plain loops, one assertion each: these meshes have tens of thousands of vertices.
  expect(m.positions.every(Number.isFinite)).toBe(true);
  let maxIndex = 0;
  for (const i of m.indices) maxIndex = Math.max(maxIndex, i);
  expect(maxIndex).toBeLessThan(verts);
  let maxNode = 0;
  for (const v of m.nodeIndex) maxNode = Math.max(maxNode, v);
  expect(maxNode).toBeLessThan(g.nodes.length);
  let worstNormal = 0;
  for (let v = 0; v < verts; v++) {
    const l = Math.hypot(m.normals[3 * v]!, m.normals[3 * v + 1]!, m.normals[3 * v + 2]!);
    worstNormal = Math.max(worstNormal, Math.abs(l - 1));
  }
  expect(worstNormal).toBeLessThan(1e-5);
}

/** Share of triangles whose face normal agrees with the vertex normals (grains face outwards). */
function windingAgreement(m: MeshData): number {
  const p = m.positions;
  let ok = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = 3 * m.indices[t]!, b = 3 * m.indices[t + 1]!, c = 3 * m.indices[t + 2]!;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nb = [b, c].reduce((s, k) => s + nx * m.normals[k]! + ny * m.normals[k + 1]! + nz * m.normals[k + 2]!, 0);
    if (nx * m.normals[a]! + ny * m.normals[a + 1]! + nz * m.normals[a + 2]! + nb > 0) ok++;
  }
  return ok / (m.indices.length / 3);
}

/** The closing of a gathered piece, as toMesh finds it (pole = the surface's extra vertex). */
function closingOf(g: StitchGraph): StitchClosing {
  const n = g.nodes.length;
  const surface = toMesh(g, "surface");
  return {
    pole: P({ ...g, positions: Float64Array.from(surface.positions) }, n),
    normal: normalOf(surface.normals, n),
    ring: g.nodes.filter((s) => s.rowId === g.rows[g.rows.length - 1]!.rowId).map((s) => s.id),
  };
}

/** The yarn pieces of a graph, with the surface normals toMesh uses. */
function yarnOf(g: StitchGraph, opts: { closing?: StitchClosing; twoSided?: boolean } = {}): YarnPiece[] {
  const normals = toMesh(g, "points").normals;
  const out: YarnPiece[] = [];
  stitchYarn(g, normals, (p) => out.push(p), opts);
  return out;
}
const grains = (pieces: YarnPiece[], id: number, kind?: YarnGrainKind) =>
  pieces.filter((p): p is YarnGrain => p.node === id && "a" in p && (kind === undefined || p.kind === kind));
const loops = (pieces: YarnPiece[], id: number) => pieces.filter((p): p is YarnLoop => p.node === id && "centre" in p);
const legLength = (g: YarnGrain) => dist(g.a, g.b);

/** Nearest hit of a ray (origin o, unit direction d) with a triangle mesh; Infinity if none. */
function raycast(m: { positions: Float32Array; indices: Uint32Array }, o: V3, d: V3): number {
  const p = m.positions;
  let best = Infinity;
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = 3 * m.indices[t]!, b = 3 * m.indices[t + 1]!, c = 3 * m.indices[t + 2]!;
    const e1: V3 = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!];
    const e2: V3 = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    const h: V3 = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = dot(e1, h);
    if (Math.abs(det) < 1e-12) continue;
    const s: V3 = [o[0] - p[a]!, o[1] - p[a + 1]!, o[2] - p[a + 2]!];
    const u = dot(s, h) / det;
    if (u < 0 || u > 1) continue;
    const q: V3 = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
    const v = dot(d, q) / det;
    if (v < 0 || u + v > 1) continue;
    const dt = dot(e2, q) / det;
    if (dt > 1e-9 && dt < best) best = dt;
  }
  return best;
}

/** `count` evenly spread unit directions (Fibonacci sphere), deterministic. */
function directions(count: number): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - y * y);
    const phi = i * Math.PI * (3 - Math.sqrt(5));
    out.push([r * Math.cos(phi), y, r * Math.sin(phi)]);
  }
  return out;
}

function centroid(g: StitchGraph): V3 {
  const c: V3 = [0, 0, 0];
  const n = g.nodes.length;
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k] = c[k]! + g.positions[3 * i + k]! / n;
  return c;
}

describe("toMesh — stitches", () => {
  it("is well-formed on a closed piece and on a flat sampler of every stitch, and draws every stitch", () => {
    for (const g of [sphere, sampler]) {
      const m = toMesh(g, "stitches");
      expect(m.style).toBe("stitches");
      expect(m.primitive).toBe("triangles");
      expectWellFormed(m, g);
      expect(windingAgreement(m)).toBeGreaterThan(0.97);
      expect(new Set(m.nodeIndex).size).toBe(g.nodes.length);
      expect(m.occlusion).toHaveLength(m.nodeIndex.length);
      expect(m.occlusion!.every((o) => o > 0.3 && o <= 1)).toBe(true);
      expectWellFormed(m.body!, g);
    }
  });

  it("is deterministic", () => {
    const a = toMesh(sphere, "stitches");
    const b = toMesh(relax(buildGraph(SPHERE)), "stitches");
    expect(Array.from(b.positions)).toEqual(Array.from(a.positions));
    expect(Array.from(b.indices)).toEqual(Array.from(a.indices));
    expect(Array.from(b.nodeIndex)).toEqual(Array.from(a.nodeIndex));
    expect(Array.from(b.body!.positions)).toEqual(Array.from(a.body!.positions));
  });

  it("keeps the vertices of a stitch near that stitch, yarn and body (nodeIndex is meaningful for picking)", () => {
    const m = toMesh(sphere, "stitches");
    const reach = 1.6 * sphere.gauge.stitchHeightMm;
    for (const arrays of [m, m.body!]) {
      for (let v = 0; v < arrays.nodeIndex.length; v += 7) {
        const p: V3 = [arrays.positions[3 * v]!, arrays.positions[3 * v + 1]!, arrays.positions[3 * v + 2]!];
        expect(dist(p, P(sphere, arrays.nodeIndex[v]!))).toBeLessThan(reach);
      }
    }
    // The body's first vertices are the nodes themselves (vertex i = node i).
    for (let i = 0; i < sphere.nodes.length; i++) expect(m.body!.nodeIndex[i]).toBe(i);
  });

  it("sweeps grains and loops with the requested resolution", () => {
    const m = toMesh(sampler, "stitches", { radialSegments: 5, arcSamples: 4 });
    expectWellFormed(m, sampler);
    // A grain: 4 rings of 5 plus its two tips; a loop: max(8, 2 × 4) = 8 rings of 5.
    const pieces = yarnOf(sampler, { twoSided: true });
    const expected = pieces.reduce((s, p) => s + ("a" in p ? 4 * 5 + 2 : 8 * 5), 0);
    expect(m.positions.length / 3).toBe(expected);
  });

  it("sizes the yarn by the stitch, not by the nominal yarn diameter", () => {
    const legWidths = [1, 4].map((yarnDiameterMm) => {
      const g = relax(buildGraph(SAMPLER, { yarnDiameterMm, stitchesPer10cm: 16 }));
      expect(g.gauge.yarnDiameterMm).toBe(yarnDiameterMm);
      const sc = node(g, "1", "SC");
      return grains(yarnOf(g), sc.id, "leg")[0]!.width / g.gauge.stitchWidthMm;
    });
    expect(legWidths[0]).toBeCloseTo(legWidths[1]!, 6);
    expect(legWidths[0]).toBeGreaterThanOrEqual(STITCH_LOOK.legWidth);
  });

  it("returns empty arrays and no body for an empty graph", () => {
    const m = toMesh(buildGraph({ schemaVersion: 1, rows: [] }), "stitches");
    expect(m.positions).toHaveLength(0);
    expect(m.indices).toHaveLength(0);
    expect(m.nodeIndex).toHaveLength(0);
    expect(m.body).toBeUndefined();
  });

  it("carries the palette index per vertex of yarn and body", () => {
    const colors = sphere.nodes.map((n) => (n.rowId === "r5" ? 1 : 0));
    const m = toMesh(sphere, "stitches", { nodeColors: colors });
    for (const arrays of [m, m.body!]) {
      expect(arrays.colorIndex).toHaveLength(arrays.nodeIndex.length);
      for (let v = 0; v < arrays.nodeIndex.length; v += 5) expect(arrays.colorIndex![v]).toBe(colors[arrays.nodeIndex[v]!]);
    }
  });
});

describe("toMesh — stitches: no see-through", () => {
  /** Rays from far outside towards the piece's centre: what each meets first. */
  function shoot(g: StitchGraph, count: number) {
    const m = toMesh(g, "stitches");
    const c = centroid(g);
    const far = 200;
    let yarn = 0, body = 0, none = 0;
    for (const d of directions(count)) {
      const o: V3 = [c[0] + far * d[0], c[1] + far * d[1], c[2] + far * d[2]];
      const dir: V3 = [-d[0], -d[1], -d[2]];
      const ty = raycast(m, o, dir);
      const tb = raycast(m.body!, o, dir);
      if (Math.min(ty, tb) >= far) none++;
      else if (ty <= tb) yarn++;
      else body++;
    }
    return { yarn, body, none, mesh: m };
  }

  it("a closed piece: every ray from outside meets yarn or body before the centre, mostly yarn", () => {
    const { yarn, body, none } = shoot(sphere, 240);
    expect(none).toBe(0);
    // The stitches cover the piece; the body only shows in the crevices between them.
    expect(yarn / (yarn + body)).toBeGreaterThan(0.88);
  });

  it("the body of a closed piece is watertight and lies under the stitches", () => {
    const m = toMesh(sphere, "stitches");
    const b = m.body!;
    const edges = new Map<string, number>();
    for (let t = 0; t < b.indices.length; t += 3) {
      for (let j = 0; j < 3; j++) {
        const x = b.indices[t + j]!, y = b.indices[t + ((j + 1) % 3)]!;
        const key = x < y ? `${x}-${y}` : `${y}-${x}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    }
    expect([...edges.values()].every((k) => k === 2)).toBe(true);
    // Every leg's underside stays above the real (smoothed, bulging) body: measured along
    // each leg, a ray down from above the leg meets the body only below the leg's full depth.
    const legs = yarnOf(sphere, { closing: closingOf(sphere) }).filter((p): p is YarnGrain => "a" in p && p.kind === "leg");
    expect(legs.length).toBeGreaterThan(200);
    let worst = Infinity;
    for (const leg of legs) {
      for (const t of [0.25, 0.5, 0.75]) {
        const r = 1 - t;
        const centre = [0, 1, 2].map((k) => r * r * leg.a[k]! + 2 * r * t * leg.c[k]! + t * t * leg.b[k]!) as V3;
        const up = 2 * leg.depth;
        const from: V3 = [centre[0] + up * leg.normal[0], centre[1] + up * leg.normal[1], centre[2] + up * leg.normal[2]];
        const hit = raycast(b, from, [-leg.normal[0], -leg.normal[1], -leg.normal[2]]);
        // Clearance between the leg's underside (full depth) and the body, in stitch widths.
        worst = Math.min(worst, (hit - up - leg.depth) / sphere.gauge.stitchWidthMm);
      }
    }
    expect(worst).toBeGreaterThan(0);
    // The body sits inside the fabric surface by the inset.
    const surface = toMesh(sphere, "surface", { smooth: "auto" });
    const inset = STITCH_LOOK.bodyInset * sphere.gauge.stitchWidthMm;
    for (let v = 0; v < sphere.nodes.length; v++) {
      const s: V3 = [surface.positions[3 * v]!, surface.positions[3 * v + 1]!, surface.positions[3 * v + 2]!];
      const q: V3 = [b.positions[3 * v]!, b.positions[3 * v + 1]!, b.positions[3 * v + 2]!];
      expect(dist(s, q)).toBeCloseTo(inset, 4);
      expect(dot(sub(s, q), normalOf(surface.normals, v))).toBeGreaterThan(0);
    }
  });

  it("an open flat piece shows stitches on both faces; a closed piece or an open tube only outside", () => {
    const flat = relax(buildGraph({ schemaVersion: 1, rows: [row("f", [st("CH", 9)], 0, "row"), ...[1, 2, 3, 4].map((k) => row(`${k}`, [st("CH"), st("SC", 8)], 8, "row"))] }));
    const normals = toMesh(flat, "points").normals;
    const sides = (pieces: YarnPiece[], g: StitchGraph, n: Float32Array) => {
      let front = 0, back = 0;
      for (const p of pieces) {
        if (!("a" in p) || p.kind !== "leg") continue;
        const mid: V3 = [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2, (p.a[2] + p.b[2]) / 2];
        if (dot(sub(p.c, mid), normalOf(n, p.node)) > 0) front++;
        else back++;
      }
      return { front, back };
    };
    const open = sides(yarnOf(flat, { twoSided: true }), flat, normals);
    expect(open.front).toBe(open.back);
    expect(open.front).toBe(2 * 4 * 8);
    // The mesh draws an open piece two-sided by itself; its body lies in the middle.
    const m = toMesh(flat, "stitches");
    const half = toMesh(flat, "stitches", { finish: "gather" }); // as if closed: one face
    expect(m.positions.length).toBeGreaterThan(1.7 * half.positions.length);
    const closed = sides(yarnOf(sphere), sphere, toMesh(sphere, "points").normals);
    expect(closed.back).toBe(0);
    // An open tube is not flat: one face of stitches, the body's other face inside.
    const tube = relax(buildGraph({ ...SPHERE, rows: SPHERE.rows.slice(0, 5) }));
    expect(isFlatPiece(flat)).toBe(true);
    expect(isFlatPiece(tube)).toBe(false);
    expect(isFlatPiece(sphere)).toBe(false);
    const openTube = toMesh(tube, "stitches", { finish: "open" });
    const asClosed = toMesh(tube, "stitches", { finish: "gather" });
    expect(openTube.positions.length).toBeLessThan(asClosed.positions.length);
    expect(openTube.body!.indices.length).toBeLessThan(asClosed.body!.indices.length); // no cap
  });

  it("leaves the body out on request", () => {
    const m = toMesh(sphere, "stitches", { body: false });
    expect(m.body).toBeUndefined();
    expect(m.positions.length).toBe(toMesh(sphere, "stitches").positions.length);
  });
});

describe("stitch yarn — per stitch code", () => {
  const pieces = yarnOf(sampler);
  const sPieces = yarnOf(sphere);
  const w = sampler.gauge.stitchWidthMm;

  it("draws an SC as a V: two legs from its parent to its top corners, and a ridge across its top", () => {
    const sc = node(sampler, "1", "SC");
    const legs = grains(pieces, sc.id, "leg");
    expect(legs).toHaveLength(2);
    expect(grains(pieces, sc.id, "ridge")).toHaveLength(1);
    expect(grains(pieces, sc.id, "wrap")).toHaveLength(0);
    const parent = P(sampler, sc.parents[0]!);
    for (const leg of legs) expect(dist(leg.a, parent)).toBeLessThan(0.35 * w);
    // The V opens upwards: the feet together, the tops a stitch width apart.
    expect(dist(legs[0]!.a, legs[1]!.a)).toBeLessThan(1e-9);
    expect(dist(legs[0]!.b, legs[1]!.b)).toBeGreaterThan(0.85 * w);
    // The ridge lies across the top.
    const ridge = grains(pieces, sc.id, "ridge")[0]!;
    expect(dist([(ridge.a[0] + ridge.b[0]) / 2, (ridge.a[1] + ridge.b[1]) / 2, (ridge.a[2] + ridge.b[2]) / 2], P(sampler, sc.id))).toBeLessThan(0.1 * w);
    // On a round piece the legs bow outwards (plump, and following the curved fabric).
    const round = node(sphere, "r5", "SC");
    for (const leg of grains(sPieces, round.id, "leg")) {
      const mid: V3 = [(leg.a[0] + leg.b[0]) / 2, (leg.a[1] + leg.b[1]) / 2, (leg.a[2] + leg.b[2]) / 2];
      expect(dot(sub(leg.c, mid), leg.normal)).toBeGreaterThan(0);
    }
  });

  it("packs neighbouring stitches so that they nearly touch: tops a stitch apart, legs and ridges meeting", () => {
    const row1 = sampler.nodes.filter((n) => n.rowId === "1");
    for (let k = 0; k + 1 < row1.length; k++) {
      const [a, b] = [row1[k]!, row1[k + 1]!];
      const ra = grains(pieces, a.id, "ridge")[0]!, rb = grains(pieces, b.id, "ridge")[0]!;
      // Ridges end to end: the gap between them under a fifth of a stitch.
      const gap = Math.min(dist(ra.b, rb.a), dist(ra.a, rb.b));
      expect(gap).toBeLessThan(0.2 * w);
      // The right leg of one and the left leg of the next end at (nearly) the same corner.
      const corners = (id: number) => grains(pieces, id, "leg").map((g) => g.b);
      const [aL, aR] = corners(a.id), [bL, bR] = corners(b.id);
      const meet = Math.min(...[aL!, aR!].flatMap((p) => [bL!, bR!].map((q) => dist(p, q))));
      expect(meet).toBeLessThan(0.2 * w);
      // Two legs side by side fill the stitch: together at least as wide as half of it.
      const leg = grains(pieces, a.id, "leg")[0]!;
      expect(4 * leg.width).toBeGreaterThan(w);
      // Neither crammed nor apart: neighbouring tops 0.8–1.25 stitch widths apart.
      const d = dist(P(sampler, a.id), P(sampler, b.id));
      expect(d).toBeGreaterThan(0.8 * w);
      expect(d).toBeLessThan(1.25 * w);
    }
  });

  it("makes taller stitches longer, with 1 (HDC, DC), 2 (TR) or 3 (DTR) wraps", () => {
    const h = (rowId: string, code: StitchCode) => legLength(grains(pieces, node(sampler, rowId, code).id, "leg")[0]!);
    const [sc, hdc, dc, tr, dtr, slst] = [h("1", "SC"), h("2", "HDC"), h("2", "DC"), h("2", "TR"), h("2", "DTR"), h("3", "SL_ST")];
    expect(dc).toBeGreaterThan(1.3 * sc);
    expect(hdc).toBeGreaterThan(sc);
    expect(tr).toBeGreaterThan(dc);
    expect(dtr).toBeGreaterThan(tr);
    expect(slst).toBeLessThan(sc);
    const wraps = (code: StitchCode) => grains(pieces, node(sampler, "2", code).id, "wrap").length;
    expect([wraps("HDC"), wraps("DC"), wraps("TR"), wraps("DTR")]).toEqual([1, 1, 2, 3]);
  });

  it("draws an INC as two V's standing in the same parent", () => {
    for (const [g, ps, inc] of [
      [sampler, pieces, node(sampler, "3", "INC")],
      [sphere, sPieces, node(sphere, "r2", "INC")],
    ] as const) {
      expect(inc.parents).toHaveLength(1);
      const legs = grains(ps, inc.id, "leg");
      expect(legs).toHaveLength(4);
      expect(grains(ps, inc.id, "ridge")).toHaveLength(2);
      const parent = P(g, inc.parents[0]!);
      const sw = g.gauge.stitchWidthMm;
      for (const leg of legs) expect(dist(leg.a, parent)).toBeLessThan(0.5 * sw);
      // The two ridges stand about a stitch width apart.
      const [r0, r1] = grains(ps, inc.id, "ridge");
      expect(dist(r0!.a, r1!.a)).toBeGreaterThan(0.6 * sw);
    }
  });

  it("draws a DEC / INVDEC as one top with a leg into each of its two parents, closed by a middle leg", () => {
    for (const [g, ps, rowId, code] of [
      [sampler, pieces, "3", "DEC"],
      [sampler, pieces, "3", "INVDEC"],
      [sphere, sPieces, "r8", "DEC"],
    ] as const) {
      const dec = node(g, rowId, code);
      expect(dec.parents).toHaveLength(2);
      expect(grains(ps, dec.id, "ridge")).toHaveLength(1);
      const legs = grains(ps, dec.id, "leg");
      expect(legs).toHaveLength(3);
      const sw = g.gauge.stitchWidthMm;
      const [p0, p1] = [P(g, dec.parents[0]!), P(g, dec.parents[1]!)];
      const feet = legs.map((l) => l.a);
      expect(Math.min(...feet.map((f) => dist(f, p0)))).toBeLessThan(0.35 * sw);
      expect(Math.min(...feet.map((f) => dist(f, p1)))).toBeLessThan(0.35 * sw);
    }
  });

  it("draws chains as links, the magic ring as a ring around its anchor, a picot as a loop on top", () => {
    for (const n of sampler.nodes.filter((n) => n.code === "CH")) {
      const own = sampler.nodes[n.id]!;
      expect(own.code).toBe("CH");
      const ls = loops(pieces, n.id);
      expect(ls).toHaveLength(1);
      expect(ls[0]!.kind).toBe("link");
      expect(grains(pieces, n.id)).toHaveLength(0);
    }
    // A turning chain's link lies between the stitch before it and its own position.
    const turn = sampler.nodes.find((n) => n.lift)!;
    const link = loops(pieces, turn.id)[0]!;
    const prev = P(sampler, turn.prev!);
    const mid = P(sampler, turn.id).map((v, k) => (v + prev[k]!) / 2) as V3;
    expect(dist(link.centre, mid)).toBeLessThan(1e-6);
    const mr = sphere.nodes.find((n) => n.code === "MR")!;
    const ring = loops(sPieces, mr.id);
    expect(ring).toHaveLength(1);
    expect(ring[0]!.kind).toBe("ring");
    expect(dist(ring[0]!.centre, P(sphere, mr.id))).toBeLessThan(1e-9);
    const picot = node(sampler, "4", "PICOT");
    const loop = loops(pieces, picot.id);
    expect(loop).toHaveLength(1);
    expect(loop[0]!.kind).toBe("picot");
  });

  it("draws a bobble as one bulb standing proud of the fabric", () => {
    const bobble = node(sampler, "4", "BOBBLE");
    const bulb = grains(pieces, bobble.id, "bulb");
    expect(bulb).toHaveLength(1);
    expect(grains(pieces, bobble.id, "leg")).toHaveLength(0);
    const sc = node(sampler, "4", "SC");
    const leg = grains(pieces, sc.id, "leg")[0]!;
    const out = (g: YarnGrain, id: number) => dot(sub(g.c, P(sampler, id)), g.normal) + g.depth;
    expect(out(bulb[0]!, bobble.id)).toBeGreaterThan(out(leg, sc.id) + 0.25 * w);
    expect(bulb[0]!.width).toBeGreaterThan(leg.width);
  });

  it("never produces NaN for degenerate frames (coincident nodes, lone chain, lone stitch)", () => {
    const chain = relax(buildGraph({ schemaVersion: 1, rows: [row("a", [st("CH", 5)], 0, "row")] }));
    expectWellFormed(toMesh(chain, "stitches"), chain);
    const lone = relax(buildGraph({ schemaVersion: 1, rows: [row("a", [st("SC")], 0)] }));
    expectWellFormed(toMesh(lone, "stitches"), lone);
    const ring = relax(buildGraph({ schemaVersion: 1, rows: [row("a", [st("MR")], 0)] }));
    expectWellFormed(toMesh(ring, "stitches"), ring);
    const squashed = { ...sphere, positions: new Float64Array(sphere.positions.length) };
    const m = toMesh(squashed, "stitches");
    expect(m.positions.every(Number.isFinite)).toBe(true);
    expect(m.normals.every(Number.isFinite)).toBe(true);
    expect(m.body!.positions.every(Number.isFinite)).toBe(true);
  });

  it("gathers the last round of a closed piece into a cinched ring at the closing pole", () => {
    const closing = closingOf(sphere);
    const out = yarnOf(sphere, { closing });
    const sw = sphere.gauge.stitchWidthMm;
    // Without a closing nothing is gathered.
    expect(sPieces.some((p) => p.kind === "gather")).toBe(false);
    for (const id of closing.ring) {
      const g = grains(out, id, "gather");
      expect(g).toHaveLength(2 * sphere.nodes[id]!.span);
      for (const x of g) {
        // From the stitch's top to the small ring around the pole — no long legs.
        expect(dist(x.a, P(sphere, id))).toBeLessThan(0.6 * sw);
        expect(dist(x.b, closing.pole)).toBeLessThan(0.5 * sw);
      }
    }
    const cinch = out.filter((p): p is YarnLoop => p.kind === "ring" && dist(p.centre, closing.pole) < 1e-9);
    expect(cinch).toHaveLength(1);
    expect(cinch[0]!.node).toBe(closing.ring[closing.ring.length - 1]);
    // The stitch mesh of the closed piece draws it: yarn of the last round right at the pole.
    const m = toMesh(sphere, "stitches");
    const last = new Set(closing.ring);
    let near = 0;
    for (let v = 0; v < m.nodeIndex.length; v++) {
      const p: V3 = [m.positions[3 * v]!, m.positions[3 * v + 1]!, m.positions[3 * v + 2]!];
      if (last.has(m.nodeIndex[v]!) && dist(p, closing.pole) < 0.5 * sw) near++;
    }
    expect(near).toBeGreaterThan(0);
  });
});

describe("stitch mesh — budget", () => {
  const big = (rounds: number, open = true): PartContent => ({
    schemaVersion: 1,
    rows: [
      row("r1", [st("MR"), st("SC", 6)], 6),
      ...Array.from({ length: 14 }, (_, k) => row(`i${k}`, [rep(6, [st("SC", k), st("INC")])], 6 * (k + 2))),
      ...Array.from({ length: rounds }, (_, k) => row(`e${k}`, [st("SC", 90)], 90)),
      ...(open ? [] : Array.from({ length: 14 }, (_, k) => row(`d${k}`, [rep(6, [st("SC", 13 - k), st("DEC")])], 6 * (14 - k)))),
    ],
  });

  it("picks the finest detail that keeps the counted grains and loops within the budget", () => {
    expect(stitchDetail(9_000)).toEqual({ radialSegments: 6, arcSamples: 5 });
    expect(stitchDetail(18_000)).toEqual({ radialSegments: 5, arcSamples: 4 });
    expect(stitchDetail(33_000)).toEqual({ radialSegments: 4, arcSamples: 3 });
    expect(stitchDetail(45_000)).toEqual({ radialSegments: 4, arcSamples: 2 });
    expect(stitchDetail(60_000)).toEqual({ radialSegments: 3, arcSamples: 2 });
    expect(stitchDetail(90_000)).toEqual({ radialSegments: 3, arcSamples: 1 });
    expect(stitchDetail(200_000)).toBeNull();
    // Loops count too, and a smaller budget lowers the detail.
    expect(stitchDetail(9_000, 20_000)).not.toEqual(stitchDetail(9_000));
    expect(stitchDetail(9_000, 0, 50_000)).toEqual({ radialSegments: 3, arcSamples: 1 });
    for (const [g, l] of [[1_000, 0], [12_000, 3_000], [40_000, 10_000]] as const) {
      const d = stitchDetail(g, l)!;
      expect(stitchMeshSize(d, g, l).vertices).toBeLessThanOrEqual(STITCH_VERTEX_BUDGET);
    }
  });

  it("counts exactly: the mesh has the vertices and indices stitchMeshSize predicts", () => {
    for (const g of [sphere, sampler]) {
      const d = { radialSegments: 5, arcSamples: 3 };
      const pieces = yarnOf(g, g === sampler ? { twoSided: true } : { closing: closingOf(g) });
      const grainCount = pieces.filter((p) => "a" in p).length;
      const size = stitchMeshSize(d, grainCount, pieces.length - grainCount);
      const m = toMesh(g, "stitches", d);
      expect(m.positions.length / 3).toBe(size.vertices);
      expect(m.indices.length).toBe(size.indices);
    }
  });

  /** Rows of `count` stitches of `code`, `rows` high, turned (flat, open). */
  const flat = (code: StitchCode, count: number, rows: number): PartContent => ({
    schemaVersion: 1,
    rows: [
      row("f", [st("CH", count + 1)], 0, "row"),
      ...Array.from({ length: rows }, (_, k) => row(`${k + 1}`, [...(k > 0 ? [st("CH", code === "SC" ? 1 : 3)] : []), st(code, count)], count, "row")),
    ],
  });
  /** Yarn vertices of a piece's stitch mesh, and whether its legs lie on both faces. */
  const yarnOfPiece = (g: StitchGraph, opts: { vertexBudget?: number; finish?: "open" | "gather" } = {}) => {
    const m = toMesh(g, "stitches", opts);
    return m.positions.length / 3;
  };

  it("never exceeds the budget: two-sided flat pieces, tall stitches, chain-heavy parts", () => {
    const budget = 40_000;
    const cases: Array<[string, StitchGraph]> = [
      ["flat SC, two-sided", buildGraph(flat("SC", 60, 40))],
      ["flat DC", buildGraph(flat("DC", 50, 30))],
      ["flat DTR", buildGraph(flat("DTR", 50, 30))],
      ["tube of TR", buildGraph({ schemaVersion: 1, rows: [row("r1", [st("MR"), st("SC", 6)], 6), ...Array.from({ length: 4 }, (_, k) => row(`i${k}`, [rep(6, [st("SC", k), st("INC")])], 6 * (k + 2))), ...Array.from({ length: 60 }, (_, k) => row(`t${k}`, [st("TR", 30)], 30))] })],
      ["chain-heavy net", buildGraph({ schemaVersion: 1, rows: [row("f", [st("CH", 400)], 0, "row"), ...Array.from({ length: 10 }, (_, k) => row(`${k + 1}`, [st("CH", 1), rep(80, [st("CH", 4), st("SC")])], 80, "row"))] })],
    ];
    for (const [name, g] of cases) {
      const verts = yarnOfPiece(g, { vertexBudget: budget });
      expect(verts, name).toBeLessThanOrEqual(budget);
      // Still a real mesh of the piece, not a token: at least a third of the budget used.
      expect(verts, name).toBeGreaterThan(budget / 3);
    }
    // A flat open piece first gives up detail, then its back face.
    const sc = buildGraph(flat("SC", 60, 40));
    expect(isFlatPiece(sc)).toBe(true);
    const legs = (opts: { vertexBudget: number }) => {
      const m = toMesh(sc, "stitches", { ...opts, finish: "open" });
      return m.positions.length / 3;
    };
    const roomy = legs({ vertexBudget: 2_000_000 });
    const tight = legs({ vertexBudget: 40_000 });
    expect(tight).toBeLessThan(roomy / 10);
    // An absurdly small budget still holds (pieces are thinned out evenly).
    expect(yarnOfPiece(sc, { vertexBudget: 1_000 })).toBeLessThanOrEqual(1_000);
    expect(yarnOfPiece(sc, { vertexBudget: 1_000 })).toBeGreaterThan(0);
  });

  it("keeps a 20,000-stitch flat piece, open on both faces, within the default budget", { timeout: 30_000 }, () => {
    const g = relax(buildGraph(flat("SC", 138, 142)), { iterations: 2 });
    expect(g.nodes.length).toBeGreaterThan(19_000);
    expect(isFlatPiece(g)).toBe(true);
    const m = toMesh(g, "stitches", { finish: "open" });
    expect(m.positions.length / 3).toBeLessThanOrEqual(STITCH_VERTEX_BUDGET);
    expect(m.indices.length / 3).toBeLessThan(2 * STITCH_VERTEX_BUDGET);
  });

  it("stays within ~110 vertices per stitch and builds 3,000 stitches quickly", () => {
    const g = relax(buildGraph(big(25, false)), { iterations: 5 });
    expect(g.nodes.length).toBeGreaterThan(2_900);
    toMesh(g, "stitches"); // warm-up (JIT)
    const t0 = performance.now();
    const m = toMesh(g, "stitches");
    const ms = performance.now() - t0;
    const verts = m.positions.length / 3 + m.body!.positions.length / 3;
    console.info(`stitches mesh: ${g.nodes.length} nodes → ${verts} vertices, ${m.indices.length / 3} triangles, ${ms.toFixed(1)} ms`);
    expect(verts / g.stitchCount).toBeLessThan(110);
    expect(ms).toBeLessThan(500); // generous for slow CI machines; typically far less
  });

  it("keeps a 10,000-stitch piece within the budget", () => {
    const g = relax(buildGraph(big(110)), { iterations: 2 });
    expect(g.stitchCount).toBeGreaterThan(10_000);
    const m = toMesh(g, "stitches");
    const verts = m.positions.length / 3;
    expect(verts).toBeLessThanOrEqual(STITCH_VERTEX_BUDGET);
    expect(m.body!.positions.length / 3).toBeLessThanOrEqual(g.nodes.length);
  });
});
