/**
 * Stitch mesh — the `"stitches"` style of `toMesh`: the piece as tightly crocheted amigurumi
 * fabric. Every stitch is a few plump grains of yarn lying on an opaque body (the fabric
 * surface, built in mesh.ts), packed so that neighbouring stitches nearly touch:
 *
 *   - legs: two grains forming a "V" from the parent's top (the foot) up to the stitch's top
 *     corners. An INC is two V's from one foot, a decrease one top with a leg into every
 *     parent (Λ). The height is whatever the relaxed geometry gives (rest lengths come from
 *     STITCH_HEIGHT_FACTOR), so a SL_ST stays very short and a DTR very tall;
 *   - the ridge: a grain across the stitch top (front and back loop), so every row reads as a
 *     horizontal ridge with the next row's V's standing on it;
 *   - wraps: one (HDC, DC), two (TR) or three (DTR) slanted grains across a tall post;
 *   - bobble, puff and popcorn: one fat bulb standing proud of the fabric by
 *     `StitchNode.bulge`; a picot is a small upright loop on top of the row;
 *   - a chain (foundation, turning or mid-row) is an elongated link lying in the fabric, the
 *     magic ring a small ring around its anchor;
 *   - a closed piece's last round, pulled shut: the tail runs from the top of every stitch of
 *     that round to a small cinched ring at the closing pole (see `StitchClosing`).
 *
 * A grain is a spindle along a quadratic Bézier: elliptical cross-section, wider in the
 * fabric than it is thick, tapering to a point at both ends. Its size follows the local
 * stitch width (`STITCH_LOOK`), not the nominal yarn diameter: real amigurumi fabric is
 * worked so tightly that the yarn fills the stitch whatever its thickness.
 *
 * Every node is placed in a local frame taken from the relaxed positions:
 *   - `d` (row direction): towards the next stitch of the same row;
 *   - `u` (up): from the stitch's parent(s) to its top (or from a chain to the stitches
 *     worked into it);
 *   - `n` (normal): the fabric normal of the surface style (outwards on closed pieces).
 * Grains sit on the outside (+n). An open piece (`twoSided`) shows its stitches on both
 * faces: every grain is drawn a second time, mirrored to −n.
 *
 * Deterministic, no randomness. Degenerate frames (coincident nodes, a lone chain) fall back
 * to arbitrary but finite axes. Every vertex keeps its node (`nodeIndex`), so highlighting a
 * row and picking a stitch work as in the other styles. Only the topology (code, prev,
 * parents, span) is read, so an INC drawn as one node with two anchors or as two nodes on
 * the same parent gives the same picture.
 *
 * Detail adapts to the piece: the yarn of one piece never has more than its vertex budget
 * (`STITCH_VERTEX_BUDGET` unless the caller gives another; a scene of several pieces gives
 * each its share). The grains and loops are counted exactly first, then the finest detail
 * level that fits is used (`stitchDetail`; 96 vertices per SC at full detail). If even the
 * coarsest does not fit, a two-sided piece drops its back face (the body covers it), then
 * ridges and wraps go, and as a last resort every k-th piece is left out.
 */

import { isFabricNode, type StitchGraph } from "./graph.js";

export interface StitchMeshOptions {
  /** Vertices around each grain. Default by piece size (6 / 5 / 4), minimum 3. */
  radialSegments?: number;
  /** Rings along each grain (between its two tips). Default by piece size (5 / 4 / 3), minimum 1. */
  arcSamples?: number;
  /** Draw the stitches on both faces of the fabric (open pieces). Default false. */
  twoSided?: boolean;
  /**
   * Upper bound of the yarn's vertices (default `STITCH_VERTEX_BUDGET`). Ignored when the
   * caller fixes the detail with `radialSegments` / `arcSamples`.
   */
  vertexBudget?: number;
}

export interface StitchMeshArrays {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  nodeIndex: Uint32Array;
  /** How open each vertex is to light, 0–1 (1: facing out; less towards the body and at the tips). */
  occlusion: Float32Array;
}

/**
 * Proportions of the amigurumi look, as fractions of the local stitch width. Widths and
 * depths are half-axes of a grain's cross-section (in the fabric / along its normal); lifts
 * are the offsets of a grain's centre line from the fabric surface along the normal.
 */
export const STITCH_LOOK = {
  /** A leg of the V: two of them fill a stitch's width, so neighbours nearly touch. */
  legWidth: 0.31,
  legDepth: 0.21,
  legLift: 0.07,
  /** How much a leg's middle bows outwards (plump). */
  legBulge: 0.06,
  /** The ridge across a stitch top. */
  ridgeWidth: 0.22,
  ridgeDepth: 0.15,
  ridgeLift: 0,
  /** Wraps of a tall stitch, in front of its legs. */
  wrapWidth: 0.13,
  wrapDepth: 0.12,
  /** Tube radius of chains, rings and the gathered tail. */
  loopThickness: 0.12,
  /**
   * Depth of the body (the opaque fabric surface) under the stitches of a closed piece:
   * below the bottom of every leg, so the yarn always lies on top and a gap between grains
   * shows the body, never the inside of the piece.
   */
  bodyInset: 0.18,
} as const;

/** Wraps across the post per stitch code (yarn-overs that stay visible on the post). */
const WRAPS: Partial<Record<string, number>> = { HDC: 1, DC: 1, TR: 2, DTR: 3 };

/**
 * Most vertices the yarn of one piece gets (the body comes on top: about one per stitch, four
 * when smoothed). Per piece: a scene of several pieces divides it among them.
 */
export const STITCH_VERTEX_BUDGET = 500_000;

/** A detail level: vertices around a grain or loop, rings along a grain. */
export interface StitchDetail {
  radialSegments: number;
  arcSamples: number;
}

/** Detail levels, finest first. The last one (triangular, one ring) only when nothing else fits. */
const DETAIL_LEVELS: readonly StitchDetail[] = [
  { radialSegments: 6, arcSamples: 5 },
  { radialSegments: 5, arcSamples: 4 },
  { radialSegments: 4, arcSamples: 3 },
  { radialSegments: 4, arcSamples: 2 },
  { radialSegments: 3, arcSamples: 2 },
  { radialSegments: 3, arcSamples: 1 },
];

/** Rings around a closed loop at a detail level. */
const loopRings = (d: StitchDetail) => Math.max(6, 2 * d.arcSamples);

/** Vertices and indices of `grains` grains and `loops` loops at detail `d`. */
export function stitchMeshSize(d: StitchDetail, grains: number, loops: number): { vertices: number; indices: number } {
  const seg = d.radialSegments, rings = d.arcSamples;
  return {
    vertices: grains * (rings * seg + 2) + loops * loopRings(d) * seg,
    indices: 6 * seg * (grains * rings + loops * loopRings(d)),
  };
}

/**
 * The finest detail level at which `grains` grains and `loops` loops stay within `budget`
 * vertices, or null when even the coarsest does not.
 */
export function stitchDetail(grains: number, loops = 0, budget = STITCH_VERTEX_BUDGET): StitchDetail | null {
  for (const level of DETAIL_LEVELS) if (stitchMeshSize(level, grains, loops).vertices <= budget) return { ...level };
  return null;
}

export type V3 = [number, number, number];

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
/** a + b·s + c·t + e·q (a point plus frame offsets). */
const at = (a: V3, b: V3, s: number, c: V3, t: number, e: V3, q: number): V3 => [
  a[0] + b[0] * s + c[0] * t + e[0] * q,
  a[1] + b[1] * s + c[1] * t + e[1] * q,
  a[2] + b[2] * s + c[2] * t + e[2] * q,
];
const lerp = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Any unit vector perpendicular to `a` (a must be a unit vector). */
function perpendicular(a: V3): V3 {
  const axis: V3 = Math.abs(a[0]) < 0.6 ? [1, 0, 0] : Math.abs(a[1]) < 0.6 ? [0, 1, 0] : [0, 0, 1];
  const p = sub(axis, mul(a, dot(axis, a)));
  return mul(p, 1 / len(p));
}

/**
 * How far the fabric between two points bulges out of the straight line between them: the
 * midpoint offset of the curve tangent to the surface at both ends (normals `na`, `nb`) — the
 * edge curve of a PN triangle, as the body's smoothing uses it — at most a quarter of the
 * distance.
 */
function curveOffset(a: V3, b: V3, na: V3, nb: V3): V3 {
  const d = sub(b, a);
  const wa = dot(d, na), wb = -dot(d, nb);
  const o: V3 = [-(wa * na[0] + wb * nb[0]) / 8, -(wa * na[1] + wb * nb[1]) / 8, -(wa * na[2] + wb * nb[2]) / 8];
  const l = len(o), limit = 0.25 * len(d);
  return l > limit && l > 0 ? mul(o, limit / l) : o;
}

/** The point at fraction `t` from `a` to `b` on that curve (approximately), with its normal. */
function onCurve(a: V3, b: V3, na: V3, nb: V3, t: number): { p: V3; n: V3 } {
  const p = add(lerp(a, b, t), mul(curveOffset(a, b, na, nb), 4 * t * (1 - t)));
  return { p, n: unit(lerp(na, nb, t), na) };
}

/** Unit vector, or `fallback` when `a` is (nearly) zero or not finite. */
function unit(a: V3, fallback: V3): V3 {
  const l = len(a);
  return l > 1e-9 && Number.isFinite(l) ? mul(a, 1 / l) : fallback;
}

/** Profile of a grain along its length (0 at the tips, 1 in the middle): plump, round-ended. */
const PROFILE_POWER = 0.25;
const profile = (s: number) => Math.sin(Math.PI * s) ** PROFILE_POWER;
const profileSlope = (s: number) => {
  const sn = Math.max(1e-6, Math.sin(Math.PI * s));
  return PROFILE_POWER * sn ** (PROFILE_POWER - 1) * Math.cos(Math.PI * s) * Math.PI;
};

/** Growable typed buffers. */
class MeshBuffer {
  positions: Float32Array;
  normals: Float32Array;
  nodeIndex: Uint32Array;
  occlusion: Float32Array;
  indices: Uint32Array;
  vertexCount = 0;
  indexCount = 0;

  constructor(vertices: number, indices: number) {
    this.positions = new Float32Array(3 * vertices);
    this.normals = new Float32Array(3 * vertices);
    this.nodeIndex = new Uint32Array(vertices);
    this.occlusion = new Float32Array(vertices);
    this.indices = new Uint32Array(indices);
  }

  reserve(vertices: number, indices: number): void {
    const v = this.vertexCount + vertices;
    if (v > this.nodeIndex.length) {
      const cap = Math.max(v, 2 * this.nodeIndex.length);
      const grow = <T extends Float32Array | Uint32Array>(a: T, size: number): T => {
        const b = new (a.constructor as new (n: number) => T)(size);
        b.set(a);
        return b;
      };
      this.positions = grow(this.positions, 3 * cap);
      this.normals = grow(this.normals, 3 * cap);
      this.nodeIndex = grow(this.nodeIndex, cap);
      this.occlusion = grow(this.occlusion, cap);
    }
    const i = this.indexCount + indices;
    if (i > this.indices.length) {
      const b = new Uint32Array(Math.max(i, 2 * this.indices.length));
      b.set(this.indices);
      this.indices = b;
    }
  }

  vertex(p: V3, n: V3, owner: number, light: number): void {
    const v = this.vertexCount++;
    this.positions[3 * v] = p[0];
    this.positions[3 * v + 1] = p[1];
    this.positions[3 * v + 2] = p[2];
    this.normals[3 * v] = n[0];
    this.normals[3 * v + 1] = n[1];
    this.normals[3 * v + 2] = n[2];
    this.nodeIndex[v] = owner;
    this.occlusion[v] = light;
  }

  result(): StitchMeshArrays {
    // Allocated to the exact size, the arrays are handed on as they are (no copy).
    const fit = <T extends Float32Array | Uint32Array>(a: T, size: number): T => (a.length === size ? a : (a.slice(0, size) as T));
    return {
      positions: fit(this.positions, 3 * this.vertexCount),
      normals: fit(this.normals, 3 * this.vertexCount),
      indices: fit(this.indices, this.indexCount),
      nodeIndex: fit(this.nodeIndex, this.vertexCount),
      occlusion: fit(this.occlusion, this.vertexCount),
    };
  }
}

/** Light on a yarn surface whose normal makes cosine `c` with the fabric's outward normal. */
const lightOf = (c: number) => 0.55 + 0.45 * Math.max(0, Math.min(1, 0.5 + 0.5 * c));

/** Sweeps grains and loops of one resolution into a buffer. */
class Sweeper {
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(
    readonly buf: MeshBuffer,
    readonly seg: number,
    readonly rings: number,
    readonly loopRings: number,
  ) {
    this.cos = new Float64Array(seg);
    this.sin = new Float64Array(seg);
    for (let s = 0; s < seg; s++) {
      this.cos[s] = Math.cos((2 * Math.PI * s) / seg);
      this.sin[s] = Math.sin((2 * Math.PI * s) / seg);
    }
  }

  /** Quads between consecutive rings `first … first + count − 1` (and back to the first when closed). */
  private stitchRings(first: number, count: number, closed: boolean): void {
    const { buf, seg } = this;
    let k = buf.indexCount;
    const spans = closed ? count : count - 1;
    for (let i = 0; i < spans; i++) {
      const r0 = first + i * seg;
      const r1 = first + ((i + 1) % count) * seg;
      for (let s = 0; s < seg; s++) {
        const s1 = (s + 1) % seg;
        const a = r0 + s, b = r0 + s1, c = r1 + s, d = r1 + s1;
        buf.indices[k++] = a;
        buf.indices[k++] = b;
        buf.indices[k++] = c;
        buf.indices[k++] = b;
        buf.indices[k++] = d;
        buf.indices[k++] = c;
      }
    }
    buf.indexCount = k;
  }

  /** A fan from vertex `tip` over the ring at `ring`, wound to face away from the grain. */
  private fan(tip: number, ring: number, end: boolean): void {
    const { buf, seg } = this;
    let k = buf.indexCount;
    for (let s = 0; s < seg; s++) {
      const p = ring + s, q = ring + ((s + 1) % seg);
      buf.indices[k++] = tip;
      buf.indices[k++] = end ? p : q;
      buf.indices[k++] = end ? q : p;
    }
    buf.indexCount = k;
  }

  /**
   * A grain: a spindle along the quadratic Bézier a → b (control c) with an elliptical
   * cross-section of half-axes `depth` (along `normal`) and `width` (across, in the fabric),
   * scaled by `profile` along its length; the tips are single vertices.
   */
  grain(g: YarnGrain): void {
    const { buf, seg, rings: m } = this;
    buf.reserve(m * seg + 2, 6 * (m - 1) * seg + 6 * seg);
    const { a, b, c, node: owner } = g;
    const width = Math.max(1e-6, g.width), depth = Math.max(1e-6, g.depth);
    const out = unit(g.normal, [0, 0, 1]);
    const chord = unit(sub(b, a), perpendicular(out));
    const L = Math.max(1e-6, len(sub(b, a)));
    const tan0 = unit(sub(c, a), chord);
    const tan1 = unit(sub(b, c), chord);
    const tip0 = buf.vertexCount;
    buf.vertex(a, mul(tan0, -1), owner, lightOf(0) * 0.85);
    const first = buf.vertexCount;
    for (let i = 1; i <= m; i++) {
      const s = i / (m + 1), r = 1 - s;
      const p: V3 = [
        r * r * a[0] + 2 * r * s * c[0] + s * s * b[0],
        r * r * a[1] + 2 * r * s * c[1] + s * s * b[1],
        r * r * a[2] + 2 * r * s * c[2] + s * s * b[2],
      ];
      const tan = unit(add(mul(sub(c, a), r), mul(sub(b, c), s)), chord);
      const en = unit(sub(out, mul(tan, dot(out, tan))), perpendicular(tan));
      const ex = cross(tan, en);
      const f = profile(s);
      const slope = profileSlope(s) / L;
      const tipLight = 0.85 + 0.15 * f;
      for (let j = 0; j < seg; j++) {
        const cs = this.cos[j]!, sn = this.sin[j]!;
        // Point on the unscaled ellipse (E) and its outward normal in the cross-section (q),
        // the normal then tilted along the grain as its profile narrows (scalar for speed).
        const ea = depth * cs, eb = width * sn;
        let qa = cs / depth, qb = sn / width;
        const ql = Math.hypot(qa, qb);
        qa /= ql;
        qb /= ql;
        const tilt = slope * (ea * qa + eb * qb);
        let nx = qa * en[0] + qb * ex[0] - tilt * tan[0];
        let ny = qa * en[1] + qb * ex[1] - tilt * tan[1];
        let nz = qa * en[2] + qb * ex[2] - tilt * tan[2];
        const nl = Math.hypot(nx, ny, nz);
        nx /= nl;
        ny /= nl;
        nz /= nl;
        const v = buf.vertexCount++;
        buf.positions[3 * v] = p[0] + f * (ea * en[0] + eb * ex[0]);
        buf.positions[3 * v + 1] = p[1] + f * (ea * en[1] + eb * ex[1]);
        buf.positions[3 * v + 2] = p[2] + f * (ea * en[2] + eb * ex[2]);
        buf.normals[3 * v] = nx;
        buf.normals[3 * v + 1] = ny;
        buf.normals[3 * v + 2] = nz;
        buf.nodeIndex[v] = owner;
        buf.occlusion[v] = lightOf(nx * out[0] + ny * out[1] + nz * out[2]) * tipLight;
      }
    }
    const tip1 = buf.vertexCount;
    buf.vertex(b, tan1, owner, lightOf(0) * 0.85);
    this.fan(tip0, first, false);
    this.stitchRings(first, m, false);
    this.fan(tip1, first + (m - 1) * seg, true);
  }

  /** A closed loop: a tube of radius `thickness` around the ellipse centre + e1·cos + e2·sin. */
  loop(l: YarnLoop): void {
    const { buf, seg } = this;
    const m = this.loopRings;
    buf.reserve(m * seg, 6 * m * seg);
    const first = buf.vertexCount;
    const out = unit(l.normal, [0, 0, 1]);
    const hint = unit(cross(l.e1, l.e2), perpendicular(unit(l.e1, [1, 0, 0])));
    const radius = Math.max(1e-6, l.thickness);
    for (let i = 0; i < m; i++) {
      const ang = (2 * Math.PI * i) / m;
      const c = Math.cos(ang), s = Math.sin(ang);
      const p = add(l.centre, add(mul(l.e1, c), mul(l.e2, s)));
      const t = unit(add(mul(l.e1, -s), mul(l.e2, c)), perpendicular(hint));
      const nn = unit(sub(hint, mul(t, dot(hint, t))), perpendicular(t));
      const bb = cross(t, nn);
      for (let j = 0; j < seg; j++) {
        const cs = this.cos[j]!, sn = this.sin[j]!;
        const r: V3 = at([0, 0, 0], nn, cs, bb, sn, nn, 0);
        buf.vertex(add(p, mul(r, radius)), r, l.node, lightOf(dot(r, out)));
      }
    }
    this.stitchRings(first, m, true);
  }
}

interface Frame {
  d: V3;
  u: V3;
  n: V3;
  /** Local stitch width (mm): the gauge width scaled by how far the neighbours really are. */
  w: number;
  /**
   * Where the node's top ends on either side (in the fabric): shared with the neighbour in
   * the same row (split in proportion to their spans), so neighbouring stitches always meet;
   * at the end of a row half its width out along `d`.
   */
  left: V3;
  right: V3;
  /** Fabric normals at `left` and `right`. */
  leftN: V3;
  rightN: V3;
}

/**
 * Local frames of all nodes. `normals` are the fabric normals of the surface style (unit,
 * 3 per node).
 */
function frames(graph: StitchGraph, normals: Float32Array): Frame[] {
  const { nodes, rows } = graph;
  const pos = graph.positions;
  const n = nodes.length;
  const w = graph.gauge.stitchWidthMm;
  const P = (i: number): V3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
  const rowOf = new Int32Array(n);
  rows.forEach((r, k) => rowOf.fill(k, r.firstNode, r.firstNode + r.nodeCount));
  const inRow = (i: number) => isFabricNode(nodes[i]!);

  const children: number[][] = Array.from({ length: n }, () => []);
  for (const node of nodes) for (const p of node.parents) children[p]!.push(node.id);

  // Raw up direction where the topology gives one.
  const upRaw: Array<V3 | null> = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!;
    const t = P(i);
    if (node.parents.length > 0) {
      let m: V3 = [0, 0, 0];
      for (const p of node.parents) m = add(m, P(p));
      upRaw[i] = sub(t, mul(m, 1 / node.parents.length));
    } else if (children[i]!.length > 0) {
      let m: V3 = [0, 0, 0];
      for (const c of children[i]!) m = add(m, P(c));
      upRaw[i] = sub(mul(m, 1 / children[i]!.length), t);
    }
    if (upRaw[i] && !(len(upRaw[i]!) > 1e-9)) upRaw[i] = null;
  }
  // Nodes without one take the nearest along the working path.
  const upLeft = new Int32Array(n);
  const upRight = new Int32Array(n);
  for (let i = 0, last = -1; i < n; i++) upLeft[i] = last = upRaw[i] ? i : last;
  for (let i = n - 1, last = -1; i >= 0; i--) upRight[i] = last = upRaw[i] ? i : last;

  const out: Frame[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!;
    const t = P(i);
    const n0 = unit([normals[3 * i]!, normals[3 * i + 1]!, normals[3 * i + 2]!], [0, 0, 1]);

    // Row direction from the neighbours in the same row.
    const l = i > 0 && rowOf[i - 1] === rowOf[i] && inRow(i - 1) && inRow(i) ? i - 1 : -1;
    const r = i + 1 < n && rowOf[i + 1] === rowOf[i] && inRow(i + 1) && inRow(i) ? i + 1 : -1;
    let dRaw: V3 = [0, 0, 0];
    let dist = 0, expected = 0;
    if (l >= 0) {
      const v = sub(t, P(l));
      dRaw = add(dRaw, v);
      dist += len(v);
      expected += ((node.span + nodes[l]!.span) / 2) * w;
    }
    if (r >= 0) {
      const v = sub(P(r), t);
      dRaw = add(dRaw, v);
      dist += len(v);
      expected += ((node.span + nodes[r]!.span) / 2) * w;
    }
    if (l < 0 && r < 0 && node.prev !== null) dRaw = sub(t, P(node.prev));
    const scale = expected > 0 && dist > 0 ? Math.min(1.6, Math.max(0.6, dist / expected)) : 1;

    const li = upLeft[i]!, ri = upRight[i]!;
    const src = li < 0 ? ri : ri < 0 || i - li <= ri - i ? li : ri;
    const up0: V3 = src >= 0 ? upRaw[src]! : cross(n0, unit(dRaw, perpendicular(n0)));

    let u = sub(up0, mul(n0, dot(up0, n0)));
    u = unit(u, unit(cross(n0, unit(dRaw, perpendicular(n0))), perpendicular(n0)));
    let d = cross(u, n0);
    d = unit(d, perpendicular(u));
    if (dot(d, dRaw) < 0) d = mul(d, -1);
    // Ends of the top on the curved fabric, not on the straight line to the neighbour (which
    // would sink under the body on a small, round piece).
    const half = 0.5 * node.span * w * scale;
    const N = (j: number): V3 => unit([normals[3 * j]!, normals[3 * j + 1]!, normals[3 * j + 2]!], n0);
    const edge = (j: number, sign: number) =>
      j >= 0 ? onCurve(t, P(j), n0, N(j), node.span / (node.span + nodes[j]!.span)) : { p: at(t, d, sign * half, u, 0, n0, 0), n: n0 };
    const le = edge(l, -1), re = edge(r, 1);
    out[i] = { d, u, n: n0, w: w * scale, left: le.p, right: re.p, leftN: le.n, rightN: re.n };
  }
  return out;
}

/**
 * Where a closed piece is pulled shut (from the surface style): the closing pole, the
 * outward normal there and the last round's stitches around it.
 */
export interface StitchClosing {
  pole: V3;
  normal: V3;
  ring: readonly number[];
}

/** What a grain of the stitch mesh is (for tests and other renderers). */
export type YarnGrainKind = "leg" | "ridge" | "wrap" | "bulb" | "gather";
export type YarnLoopKind = "link" | "ring" | "picot";

/**
 * A grain of yarn: a spindle along the quadratic Bézier `a → b` (control `c`) with an
 * elliptical cross-section of half-axes `depth` along `normal` and `width` across it.
 */
export interface YarnGrain {
  kind: YarnGrainKind;
  node: number;
  a: V3;
  c: V3;
  b: V3;
  /** Unit normal of the fabric face the grain lies on (outwards; inwards on the back face). */
  normal: V3;
  width: number;
  depth: number;
}

/** A closed loop of yarn: a tube of radius `thickness` around centre + e1·cos + e2·sin. */
export interface YarnLoop {
  kind: YarnLoopKind;
  node: number;
  centre: V3;
  e1: V3;
  e2: V3;
  thickness: number;
  /** Unit normal of the fabric there (for shading). */
  normal: V3;
}

export type YarnPiece = YarnGrain | YarnLoop;

export interface StitchYarnOptions {
  /** A closed piece's closing pole: its last round is then gathered there. */
  closing?: StitchClosing;
  /** Also the back face's grains (open pieces), mirrored to −n. */
  twoSided?: boolean;
}

/**
 * The yarn pieces of every stitch, in node order. `normals`: fabric normal per node (unit,
 * 3 per node, as for the surface style).
 *
 * Works on the topology alone (code, prev, parents, span), so a stitch reads the same
 * whether an increase is one node offering two anchors or two nodes on one parent.
 */
export function stitchYarn(
  graph: StitchGraph,
  normals: Float32Array,
  emit: (piece: YarnPiece) => void,
  opts: StitchYarnOptions = {},
): void {
  const { nodes } = graph;
  const n = nodes.length;
  if (n === 0) return;
  const F = frames(graph, normals);
  const pos = graph.positions;
  const P = (i: number): V3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
  const K = STITCH_LOOK;
  const sides = opts.twoSided ? [1, -1] : [1];

  /**
   * One stitch standing on `bottoms` (parent tops) whose top runs from `cl` to `cr` (on the
   * fabric), on the face `side` (+1 outside, −1 back face): legs, ridge, wraps or a bulb.
   * `shift` moves a single foot along the row (the two stitches of an increase stand side by
   * side in one parent, their inner legs crossing).
   */
  const stitch = (
    cl: V3,
    cr: V3,
    nl: V3,
    nr: V3,
    f: Frame,
    bottoms: V3[],
    bottomNormals: V3[],
    wraps: number,
    bulge: number,
    owner: number,
    side: number,
    shift: number,
  ) => {
    // Sizes in the fabric follow the local stitch width; sizes across it (lift, depth, bow)
    // the gauge's, like the body's inset, so a stretched stitch never sinks into the body.
    const w = f.w;
    const wn = graph.gauge.stitchWidthMm;
    const nn = mul(f.n, side);
    const top = lerp(cl, cr, 0.5);
    const centre = mul(bottoms.reduce<V3>((s, b) => add(s, b), [0, 0, 0]), 1 / bottoms.length);
    const h = Math.max(0.3 * w, dot(sub(top, centre), f.u));
    // A row pulled taller than square (firm stuffing) gets plumper yarn, so it stays closed.
    const plump = Math.sqrt(Math.min(1.35, Math.max(1, h / w)));
    const lift = K.legLift * wn;
    /**
     * A grain from `a` to `b` (surface normals `na`, `nb` there): it follows the curved fabric
     * between them and bows out by `bow` on top of that.
     */
    const grain = (kind: YarnGrainKind, a: V3, b: V3, na: V3, nb: V3, bow: number, width: number, depth: number) => {
      const c = add(at(lerp(a, b, 0.5), nn, bow, f.d, 0, f.u, 0), mul(curveOffset(a, b, na, nb), 2));
      emit({ kind, node: owner, a, b, c, normal: nn, width, depth });
    };

    // The ridge across the top: the loops the next row is worked into.
    const rl = K.ridgeLift * wn;
    grain("ridge", at(cl, nn, rl, f.u, 0, f.d, 0), at(cr, nn, rl, f.u, 0, f.d, 0), nl, nr, 0.03 * wn, K.ridgeWidth * w * plump, K.ridgeDepth * wn);

    // Feet, left to right along the row: just above each parent's ridge.
    const feet = bottoms
      .map((b, k) => ({ b, n: bottomNormals[k]!, s: dot(sub(b, top), f.d) }))
      .sort((x, y) => x.s - y.s)
      .map(({ b, n }) => ({ p: at(b, f.u, 0.05 * h, nn, lift, f.d, bottoms.length === 1 ? shift : 0), n }));
    // Top corners, just under this stitch's ridge.
    const TL = at(cl, f.u, -0.05 * h, nn, lift, f.d, 0);
    const TR = at(cr, f.u, -0.05 * h, nn, lift, f.d, 0);
    const first = feet[0]!, last = feet[feet.length - 1]!;

    if (bulge > 0 && side > 0) {
      // Bobble, puff, popcorn: one fat bulb standing proud of the right side of the fabric
      // (on the back face the stitch shows its legs).
      const b = at(top, f.u, -0.05 * h, nn, lift, f.d, 0);
      grain("bulb", lerp(first.p, last.p, 0.5), b, first.n, f.n, bulge + 0.1 * wn, 0.42 * w, 0.22 * wn + 0.5 * bulge);
      return;
    }
    const bow = K.legBulge * wn;
    const legW = K.legWidth * w * plump, legD = K.legDepth * wn;
    // The V: a leg from the (first / last) foot to each top corner. A decrease (several
    // parents) has its legs from its outer feet; a middle leg from between them to the top
    // closes the Λ.
    grain("leg", first.p, TL, first.n, nl, bow, legW, legD);
    grain("leg", last.p, TR, last.n, nr, bow, legW, legD);
    if (feet.length > 1) {
      const mid = onCurve(first.p, last.p, first.n, last.n, 0.5);
      grain("leg", mid.p, at(top, f.u, -0.05 * h, nn, lift, f.d, 0), mid.n, f.n, bow, legW, legD);
    }

    for (let j = 0; j < wraps; j++) {
      // HDC: its single yarn-over sits high on the post; otherwise evenly spaced.
      const fpos = wraps === 1 && nodes[owner]!.code === "HDC" ? 0.62 : (j + 1) / (wraps + 1);
      const tilt = 0.16 / wraps;
      const front = K.legDepth * wn + 0.3 * K.wrapDepth * wn;
      const a = at(lerp(first.p, TL, Math.max(0.05, fpos - tilt)), f.d, -0.08 * w, nn, front, f.u, 0);
      const b = at(lerp(last.p, TR, Math.min(0.95, fpos + tilt)), f.d, 0.08 * w, nn, front, f.u, 0);
      grain("wrap", a, b, f.n, f.n, 0.05 * wn, K.wrapWidth * w, K.wrapDepth * wn);
    }
  };

  const loopT = (f: Frame) => K.loopThickness * f.w;
  /** Chain link (an elongated loop in the fabric plane) from `a` to `b`. */
  const link = (a: V3, b: V3, f: Frame, owner: number) => {
    const along = sub(b, a);
    const l = len(along);
    const dir = unit(along, f.d);
    const side = unit(cross(f.n, dir), f.u);
    const t = loopT(f);
    emit({
      kind: "link",
      node: owner,
      centre: lerp(a, b, 0.5),
      e1: mul(dir, Math.max(0.5 * l - 0.5 * t, 1.5 * t)),
      e2: mul(side, 0.22 * f.w),
      thickness: t,
      normal: f.n,
    });
  };

  for (let i = 0; i < n; i++) {
    const node = nodes[i]!;
    const f = F[i]!;
    const t = P(i);
    if (node.code === "MR") {
      const rr = 0.28 * f.w;
      emit({ kind: "ring", node: i, centre: t, e1: mul(f.d, rr), e2: mul(cross(f.n, f.d), rr), thickness: loopT(f), normal: f.n });
      continue;
    }
    if (node.code === "PICOT") {
      // A small upright loop on top of the row.
      const rr = 0.25 * f.w;
      emit({ kind: "picot", node: i, centre: at(t, f.d, 0, f.u, rr + 0.1 * f.w, f.n, 0), e1: mul(f.d, rr), e2: mul(f.u, rr), thickness: loopT(f), normal: f.n });
      continue;
    }
    if (node.code === "CH") {
      if (node.lift && node.prev !== null) {
        const q = P(node.prev);
        link(lerp(q, t, 0.08), lerp(q, t, 0.92), f, i);
      } else {
        const half = 0.45 * f.w;
        link(at(t, f.d, -half, f.u, 0, f.n, 0), at(t, f.d, half, f.u, 0, f.n, 0), f, i);
      }
      continue;
    }

    const bottoms: V3[] = node.parents.map(P);
    const bottomNormals: V3[] = node.parents.map((p) => F[p]!.n);
    if (bottoms.length === 0) {
      const h = node.height > 0 ? node.height : graph.gauge.stitchHeightMm;
      bottoms.push(at(t, f.u, -h, f.d, 0, f.n, 0));
      bottomNormals.push(f.n);
    }
    const wraps = WRAPS[node.code] ?? 0;
    const parts = Math.max(1, node.span);
    // The bobble family stands proud of the fabric.
    const bulge = (node.bulge ?? 0) * f.w;
    // A node that stands for two stitches (an INC offering two anchors) is drawn as two
    // stitches side by side on the same parent(s).
    for (const side of sides) {
      for (let k = 0; k < parts; k++) {
        const offset = k - (parts - 1) / 2;
        // The parts of a wide node split its top along the curved fabric.
        const span = (x: number) => (x <= 0.5 ? onCurve(f.left, t, f.leftN, f.n, 2 * x) : onCurve(t, f.right, f.n, f.rightN, 2 * x - 1));
        const el = span(k / parts), er = span((k + 1) / parts);
        stitch(el.p, er.p, el.n, er.n, f, bottoms, bottomNormals, wraps, bulge, i, side, 0.3 * offset * f.w);
      }
    }
  }

  // The last round pulled shut: the tail runs through the loops of each of its stitches and
  // is cinched into a small ring at the pole, drawing the stitch tops in like a star.
  const closing = opts.closing;
  if (closing && closing.ring.length >= 3) {
    const { pole, ring } = closing;
    const axis = unit(closing.normal, [0, 1, 0]);
    const sw = graph.gauge.stitchWidthMm;
    const rr = 0.16 * sw;
    for (const id of ring) {
      const f = F[id]!;
      const parts = Math.max(1, nodes[id]!.span);
      // One gathered loop per corner of each stitch top.
      for (let k = 0; k < 2 * parts; k++) {
        const a = at(lerp(f.left, f.right, (k + 0.5) / (2 * parts)), f.n, K.legLift * f.w, f.d, 0, f.u, 0);
        const out = sub(a, pole);
        const radial = unit(sub(out, mul(axis, dot(out, axis))), f.u);
        const b = add(pole, mul(radial, rr));
        const span = len(sub(b, a));
        emit({
          kind: "gather",
          node: id,
          a,
          b,
          c: at(lerp(a, b, 0.5), axis, 0.12 * span + 0.05 * sw, f.d, 0, f.n, 0),
          normal: axis,
          width: 0.8 * K.legWidth * f.w,
          depth: K.legDepth * f.w,
        });
      }
    }
    const e1 = perpendicular(axis);
    emit({
      kind: "ring",
      node: ring[ring.length - 1]!,
      centre: pole,
      e1: mul(e1, rr),
      e2: mul(cross(axis, e1), rr),
      thickness: K.loopThickness * sw,
      normal: axis,
    });
  }
}

/**
 * The stitch mesh of a graph. `normals`: fabric normal per node (unit, as for the surface
 * style); `closing`: where a closed piece is pulled shut (see `stitchYarn`).
 */
export function stitchMesh(
  graph: StitchGraph,
  normals: Float32Array,
  opts: StitchMeshOptions = {},
  closing?: StitchClosing,
): StitchMeshArrays {
  const budget = Math.max(0, opts.vertexBudget ?? STITCH_VERTEX_BUDGET);
  const fixed: StitchDetail | null =
    opts.radialSegments !== undefined || opts.arcSamples !== undefined
      ? {
          radialSegments: Math.max(3, Math.floor(opts.radialSegments ?? DETAIL_LEVELS[0]!.radialSegments)),
          arcSamples: Math.max(1, Math.floor(opts.arcSamples ?? DETAIL_LEVELS[0]!.arcSamples)),
        }
      : null;
  const collect = (twoSided: boolean, essentials: boolean): YarnPiece[] => {
    const out: YarnPiece[] = [];
    stitchYarn(
      graph,
      normals,
      (p) => {
        // Short of vertices, ridges and wraps go first: the legs keep the stitches readable.
        if (essentials && (p.kind === "ridge" || p.kind === "wrap")) return;
        out.push(p);
      },
      { ...(closing ? { closing } : {}), twoSided },
    );
    return out;
  };
  const count = (pieces: readonly YarnPiece[]) => {
    let grains = 0;
    for (const p of pieces) if ("a" in p) grains++;
    return { grains, loops: pieces.length - grains };
  };

  let pieces: YarnPiece[] = [];
  let detail: StitchDetail | null = null;
  if (fixed) {
    pieces = collect(opts.twoSided ?? false, false);
    detail = fixed;
  } else {
    // Finer levels first; the back face of a two-sided piece, the coarsest level, then ridges
    // and wraps are given up in that order, until the yarn fits the budget.
    const preferred = DETAIL_LEVELS.slice(0, -1);
    const attempts: Array<{ twoSided: boolean; essentials: boolean; levels: readonly StitchDetail[] }> = [
      ...(opts.twoSided ? [{ twoSided: true, essentials: false, levels: preferred }] : []),
      { twoSided: false, essentials: false, levels: DETAIL_LEVELS },
      { twoSided: false, essentials: true, levels: DETAIL_LEVELS },
    ];
    for (const attempt of attempts) {
      pieces = collect(attempt.twoSided, attempt.essentials);
      const { grains, loops } = count(pieces);
      detail = attempt.levels.find((d) => stitchMeshSize(d, grains, loops).vertices <= budget) ?? null;
      if (detail) break;
    }
    if (!detail) {
      // Last resort: the coarsest level, every k-th piece left out evenly (the body shows there).
      detail = DETAIL_LEVELS[DETAIL_LEVELS.length - 1]!;
      const { grains, loops } = count(pieces);
      const keep = budget / Math.max(1, stitchMeshSize(detail, grains, loops).vertices);
      pieces = pieces.filter((_, i) => Math.floor((i + 1) * keep) > Math.floor(i * keep));
      while (pieces.length > 0 && stitchMeshSize(detail, count(pieces).grains, count(pieces).loops).vertices > budget) pieces.pop();
    }
  }
  const { grains, loops } = count(pieces);
  const size = stitchMeshSize(detail, grains, loops);
  const buf = new MeshBuffer(size.vertices, size.indices);
  const sw = new Sweeper(buf, detail.radialSegments, detail.arcSamples, loopRings(detail));
  for (const p of pieces) {
    if ("a" in p) sw.grain(p);
    else sw.loop(p);
  }
  return buf.result();
}
