/**
 * Relaxation — settles the procedural layout of a stitch graph into a plausible shape.
 *
 * The solver works on a particle model of the fabric, finer than the graph:
 *
 *   - one particle per fabric stitch: an `INC` node (two stitches on one parent) becomes two
 *     particles a stitch width apart, each worked into the same parent; the node's output
 *     position is their midpoint. Every other node is one particle. So every round is a ring
 *     of evenly sized stitches instead of a ring with six double-wide lumps;
 *   - a pole particle that closes the last round of a closed piece (the hole pulled shut when
 *     finishing), mirroring the magic ring at the other end. It is not part of the output.
 *
 * The finish (`RelaxOptions.finish`, a part's `finish` in format v2) decides the last round:
 * gathered at the pole, left open, or flattened into a straight seam whose two halves are
 * joined stitch by stitch (see `RelaxOptions.finish`). Picots are carried along the yarn path
 * only; they are not part of any round. The stitches of a stitch group lean out of their
 * shared slot like an increase's (`StitchNode.lean`).
 *
 * Position-based Verlet integration: each step carries the particles' momentum forward
 * (damped), then projects constraints in a fixed order:
 *
 *   1. springs — Gauss–Seidel sweeps, alternating forward and backward so neither end of the
 *      work is favoured:
 *        - the yarn path (`prev`), the vertical links to the parent stitches (to the very
 *          slot of `parentSlots`, slanted legs leaning by `LEG_LEAN`), and the seam of every
 *          closed round (its last stitch sits next to its first — the spiral's yarn path
 *          alone leaves that seam open);
 *        - bending: springs between second neighbours along each row whose rest length is
 *          the chord of the row's own circle (2·w·cos(π/S) for a round of S stitches, 2·w for
 *          a flat row). Real fabric resists sharp kinks; without this a stuffed piece pillows
 *          between its stitches and its flat increase discs stay flat;
 *   2. radial start-up stabiliser — the particles of every closed round are nudged towards
 *      the radius their circumference implies (C / 2π), around the round's own centroid. It
 *      fades out linearly over the first half of the iterations, so the final shape is
 *      decided by the springs, the stuffing and the repulsion alone. Oval rounds (worked
 *      around a foundation chain, and the closed rounds after it) are left out: the chain
 *      inside keeps them long, a circle would be the wrong target;
 *   3. stuffing — closed pieces (opened with a magic ring or an oval start around a
 *      foundation chain, ending in a small round) are
 *      inflated like a stuffed amigurumi: a uniform pressure moves every particle along the
 *      volume gradient (the area-weighted surface normal). The pressure is integral-
 *      controlled on the fabric's mean stretch — it rises until the stitches are stretched
 *      by `STUFFED_STRAIN` on average — so a ball and a long sausage end up equally firm
 *      instead of the sausage being blown up. Unilateral: it only ever pushes outwards;
 *   4. repulsion — particles closer than ~¾ stitch that are not directly linked push apart
 *      (spatial hash, O(n)), which keeps folded fabric from passing through itself.
 *
 * Deterministic: the only randomness is a small seeded jitter on the start positions (it
 * breaks the perfect symmetry of the layout so flat fabric can buckle if it must).
 *
 * Output pose: rounds grow along +Y (the axis through the rounds' centres), flat pieces lie
 * in the XY plane with the working direction of the rows along X and rows growing along +Y.
 * A piece with an oval start (rounds worked around a foundation chain) has its chain along X.
 * The piece is centred on the Y axis and rests on y = 0. Units are millimetres.
 *
 * What the shape depends on: the gauge's stitch height relative to its width. The classic
 * flat-circle rule (6 increases per round lie flat) holds for 2π·h ≈ 6·w; the engine's
 * default yarn table has square stitches (2π·h/w ≈ 6.3), so six increases lie flat or cup
 * very slightly, never ruffle. The 8-round sphere of
 * docs/FORMAT.md (one even round) still comes out as a flattened ball — its pole-to-pole path
 * is barely longer than its equator radius. That is the fabric's geometry, not a solver
 * artefact; the classic ball with four even rounds is round.
 */

import { isFabricNode, LEG_LEAN, type StitchGraph, joinRings, joinStrip } from "./graph.js";
import { createRandom } from "./random.js";
import type { Finish, PartContent, Stuffing } from "./schema.js";

export interface RelaxOptions {
  /** Verlet steps. Default 300. Runtime is linear in iterations × nodes. */
  iterations?: number;
  /** Seed of the start-position jitter. Default 1. */
  seed?: number;
  /** Spring projection stiffness, 0–1. Default 1. */
  stiffness?: number;
  /** Fraction of velocity removed per step, 0–1. Default 0.2. */
  damping?: number;
  /**
   * Start-up strength of the radial stabiliser for closed rounds, 0–1. Default 0.3. Fades
   * linearly to zero over the first half of the iterations.
   */
  radial?: number;
  /** Strength of node–node repulsion, 0–1. Default 0.3. */
  repulsion?: number;
  /**
   * Bending stiffness of the fabric along its rows, 0–1 (relative to the stretch springs).
   * Default 1. 0 gives a limp net that pillows between stitches when stuffed.
   */
  bending?: number;
  /**
   * Stuffing, 0–1: how firmly the piece is stuffed (0 = none, 1 = firm: the stitches end up
   * stretched by about 8 % on average). `"auto"` (default) uses 1 for a gathered finish
   * (closed pieces, see `isClosedPiece`) and 0 otherwise — open pieces would only balloon,
   * and a piece crocheted flat shut (ears, arms) is usually left unstuffed. A part's own
   * level maps via `STUFFING_LEVELS` (none 0, light 0.5, firm 1).
   */
  stuffing?: number | "auto";
  /** Start jitter as a fraction of the stitch width. Default 0.02. */
  jitter?: number;
  /** Rotate/translate the result into the canonical pose (see module doc). Default true. */
  pose?: boolean;
  /**
   * Override whether the piece is closed (last round pulled shut, stuffed). Default:
   * `isClosedPiece`.
   * Use it for a piece the heuristic gets wrong, e.g. an open tube that narrows at the end.
   * `finish` wins over it.
   */
  closed?: boolean;
  /**
   * How the last round is finished (the part's `finish`, format v2):
   *   - `"gather"`: pulled shut through its front loops — a pole particle closes it, like
   *     the magic ring at the start (what `closed: true` does);
   *   - `"open"`: left open (what `closed: false` does);
   *   - `"flat"`: flattened and crocheted shut through both layers — the two halves of the
   *     last round are joined stitch by stitch (its k-th stitch to its k-th from the end, so
   *     the folds lie at the round's start and opposite it), giving a straight seam.
   * Default: `"gather"` or `"open"` from `closed` (see `resolveFinish`).
   */
  finish?: Finish;
}

/** Stuffing value (`RelaxOptions.stuffing`) of each `PartContent.stuffing` level. */
export const STUFFING_LEVELS: Record<Stuffing, number> = { none: 0, light: 0.5, firm: 1 };

/**
 * The finish the relaxation uses: `opts.finish`, else `"gather"` / `"open"` from
 * `opts.closed`, else from `isClosedPiece`.
 */
export function resolveFinish(graph: StitchGraph, opts: Pick<RelaxOptions, "finish" | "closed"> = {}): Finish {
  // Sewing the end onto the start needs a chain ring to start with (else it stays open).
  if (opts.finish === "join") return joinRings(graph.nodes, graph.rows) ? "join" : "open";
  if (opts.finish) return opts.finish;
  const closed = typeof opts.closed === "boolean" ? opts.closed : isClosedPiece(graph);
  return closed ? "gather" : "open";
}

/**
 * Relaxation options a part asks for itself (format v2): its `finish`, and its `stuffing`
 * level mapped by `STUFFING_LEVELS`. Empty for a part that says neither.
 */
export function relaxOptionsForPart(content: Pick<PartContent, "finish" | "stuffing">): Pick<RelaxOptions, "finish" | "stuffing"> {
  const out: Pick<RelaxOptions, "finish" | "stuffing"> = {};
  if (content.finish) out.finish = content.finish;
  if (content.stuffing) out.stuffing = STUFFING_LEVELS[content.stuffing];
  return out;
}

/**
 * A piece is closed when it starts closed — with a magic ring, or with a foundation chain and
 * a round worked around it (an oval start) —, consists only of rounds after that and is
 * decreased at the end: its last round has less than half the stitches of its widest one
 * (the last hole is pulled shut when finishing). A straight tube — an arm, say — is open.
 */
export function isClosedPiece(graph: StitchGraph): boolean {
  const all = graph.rows;
  if (all.length < 3) return false;
  const oval = all[0]!.kind === "chain" && all[1]!.around === true;
  if (all[0]!.kind !== "ring" && !oval) return false;
  const rows = oval ? all.slice(1) : all;
  if (!rows.every((r) => r.closed)) return false;
  const max = Math.max(...rows.map((r) => r.widthStitches));
  return rows[rows.length - 1]!.widthStitches < 0.5 * max;
}

/**
 * Per graph row: whether it is an oval round — a round worked around a foundation chain, or a
 * closed round in an unbroken run of closed rounds after one. Their circumference is no circle
 * (the chain keeps them long), so the radial stabiliser leaves them alone.
 */
function ovalRounds(graph: StitchGraph): boolean[] {
  const out: boolean[] = [];
  graph.rows.forEach((r, i) => {
    out.push(r.around === true || (i > 0 && out[i - 1]! && r.closed && r.kind !== "ring"));
  });
  return out;
}

/**
 * Relax a graph. Returns a new graph (same topology, `positions` replaced, `relaxed: true`);
 * the input is not modified.
 */
export function relax(graph: StitchGraph, opts: RelaxOptions = {}): StitchGraph {
  const n = graph.nodes.length;
  if (n === 0) return { ...graph, positions: new Float64Array(0), relaxed: true };

  const finish = resolveFinish(graph, opts);
  const bendingK = clamp01(num(opts.bending, 1));
  const model = buildParticles(graph, finish, bendingK);
  const system = assembleSystem([{ model, stuffing: stuffingOf(opts, finish) }], []);
  solveSystem(system, opts, graph.gauge.stitchWidthMm, graph.gauge.stitchHeightMm);
  const out = nodePositions(model, system.pos, 0, n);
  const relaxed = { ...graph, positions: out, relaxed: true };
  if (opts.pose ?? true) canonicalPose(relaxed);
  return relaxed;
}

/** A particle of a body of `relaxBodies`: the `k`-th fabric stitch of node `node` (an INC has two). */
export interface ParticleRef {
  body: number;
  node: number;
  k?: number;
}

/** A spring between particles of different bodies (a join), relative stiffness `k` (default 1). */
export interface BodySpring {
  a: ParticleRef;
  b: ParticleRef;
  rest: number;
  k?: number;
}

/** One piece of a joint relaxation. */
export interface RelaxBody {
  graph: StitchGraph;
  finish: Finish;
  /** Stuffing 0–1 (`stuffingOf`). */
  stuffing: number;
  /** Where its procedural layout starts in the common frame: rotation (row-major 3×3) and translation. */
  place?: { rotation: readonly number[]; translation: readonly number[] };
  /** Extra triangles counted to its surface for the stuffing (the fabric across a join). */
  tris?: ReadonlyArray<readonly [ParticleRef, ParticleRef, ParticleRef]>;
}

export interface RelaxBodiesOptions extends Omit<RelaxOptions, "finish" | "closed" | "stuffing"> {
  /** Body whose canonical pose the whole result takes (default 0). */
  root?: number;
}

export interface RelaxBodiesResult {
  /** Per body: node positions (mm) in the common frame. */
  positions: Float64Array[];
  /** Positions of the tracked particles, in the same frame. */
  tracked: Float64Array;
}

/** Fabric stitches (particles) of a node in the relaxation: an INC has two, everything else one. */
export function stitchParticles(node: { lift: boolean; code: string; span: number }): number {
  return !node.lift && node.code !== "MR" && node.span > 1 ? Math.round(node.span) : 1;
}

/**
 * Relax several pieces together, linked by `springs` (parts joined while crocheting): every
 * body keeps its own springs, rings, finish and stuffing (its own pressure on its own surface
 * plus `tris`); the links come after them; repulsion acts across all. Deterministic like
 * `relax`. With `pose` (default true) the result takes the canonical pose of the `root` body,
 * every body moved with it.
 */
export function relaxBodies(
  bodies: readonly RelaxBody[],
  springs: readonly BodySpring[],
  opts: RelaxBodiesOptions = {},
  track: readonly ParticleRef[] = [],
): RelaxBodiesResult {
  const bendingK = clamp01(num(opts.bending, 1));
  const models = bodies.map((b) => buildParticles(b.graph, b.finish, bendingK));
  const offsets: number[] = [];
  let total = 0;
  for (const m of models) {
    offsets.push(total);
    total += m.count;
  }
  const at = (r: ParticleRef): number => {
    const m = models[r.body]!;
    const e = m.extraCount[r.node]!;
    const k = Math.min(e, Math.max(0, Math.floor(r.k ?? 0)));
    return offsets[r.body]! + (k === 0 ? r.node : m.extraStart[r.node]! + k - 1);
  };
  bodies.forEach((b, i) => {
    if (!b.place) return;
    const R = b.place.rotation;
    const T = b.place.translation;
    const p = models[i]!.pos;
    for (let j = 0; j + 2 < p.length; j += 3) {
      const x = p[j]!, y = p[j + 1]!, z = p[j + 2]!;
      p[j] = R[0]! * x + R[1]! * y + R[2]! * z + T[0]!;
      p[j + 1] = R[3]! * x + R[4]! * y + R[5]! * z + T[1]!;
      p[j + 2] = R[6]! * x + R[7]! * y + R[8]! * z + T[2]!;
    }
  });
  const system = assembleSystem(
    bodies.map((b, i) => {
      const body: SystemBody = { model: models[i]!, stuffing: b.stuffing };
      if (b.tris && b.tris.length > 0) body.tris = b.tris.flatMap((t) => t.map(at));
      return body;
    }),
    springs.map((s) => ({ a: at(s.a), b: at(s.b), rest: s.rest, k: s.k ?? 1 })),
  );
  const g0 = bodies[0]?.graph;
  if (!g0) return { positions: [], tracked: new Float64Array(0) };
  solveSystem(system, opts, g0.gauge.stitchWidthMm, g0.gauge.stitchHeightMm);
  const positions = bodies.map((b, i) => nodePositions(models[i]!, system.pos, offsets[i]!, b.graph.nodes.length));
  const tracked = new Float64Array(3 * track.length);
  track.forEach((r, i) => {
    const p = at(r);
    tracked[3 * i] = system.pos[3 * p]!;
    tracked[3 * i + 1] = system.pos[3 * p + 1]!;
    tracked[3 * i + 2] = system.pos[3 * p + 2]!;
  });
  if (opts.pose ?? true) {
    const root = Math.min(bodies.length - 1, Math.max(0, Math.floor(opts.root ?? 0)));
    const others = positions.filter((_, i) => i !== root);
    canonicalPose({ ...bodies[root]!.graph, positions: positions[root]! }, [...others, tracked]);
  }
  return { positions, tracked };
}

/** The stuffing value (0–1) of `opts` for a piece finished `finish` (see `RelaxOptions.stuffing`). */
export function stuffingOf(opts: Pick<RelaxOptions, "stuffing">, finish: Finish): number {
  return opts.stuffing === undefined || opts.stuffing === "auto" ? (finish === "gather" || finish === "join" ? 1 : 0) : clamp01(num(opts.stuffing, 0));
}

/** One position per node (the mean of its particles) of a body whose particles start at `offset`. */
function nodePositions(model: Particles, pos: Float64Array, offset: number, n: number): Float64Array {
  const out = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    const first = model.extraStart[i]!;
    const extra = model.extraCount[i]!;
    for (let k = 0; k < 3; k++) {
      let s = pos[3 * (offset + i) + k]!;
      for (let e = 0; e < extra; e++) s += pos[3 * (offset + first + e) + k]!;
      out[3 * i + k] = s / (extra + 1);
    }
  }
  return out;
}

/** A spring between two particles of a system (global indices), e.g. a join between parts. */
export interface SystemSpring {
  a: number;
  b: number;
  rest: number;
  k: number;
}

/** One body of a system: a piece's particle model and its stuffing; extra surface for its pressure. */
interface SystemBody {
  model: Particles;
  stuffing: number;
  /** Extra surface triangles over global particle indices (joins), counted to this body's volume. */
  tris?: readonly number[];
}

/** Several particle models solved together (one model: `relax`). */
interface ParticleSystem {
  count: number;
  pos: Float64Array;
  ea: Uint32Array;
  eb: Uint32Array;
  er: Float64Array;
  ek: Float64Array;
  es: Uint8Array;
  /** Per spring: the body whose stretch it measures (fabric springs), −1 for none. */
  eg: Int32Array;
  rings: Array<{ ids: Uint32Array; radius: number }>;
  bodies: Array<{ offset: number; count: number; tris: Uint32Array; stuffing: number }>;
}

/**
 * Put particle models side by side into one system: body b's particle i is `offsets[b] + i`;
 * `links` (global indices) come after every body's own springs.
 */
function assembleSystem(bodies: readonly SystemBody[], links: readonly SystemSpring[]): ParticleSystem & { offsets: number[] } {
  const offsets: number[] = [];
  let count = 0;
  let springs = links.length;
  for (const b of bodies) {
    offsets.push(count);
    count += b.model.count;
    springs += b.model.er.length;
  }
  if (bodies.length === 1 && links.length === 0) {
    // One piece: its own arrays as they are.
    const m = bodies[0]!.model;
    const eg = new Int32Array(m.er.length);
    for (let i = 0; i < eg.length; i++) eg[i] = m.es[i] === 1 ? 0 : -1;
    return {
      count,
      pos: m.pos,
      ea: m.ea,
      eb: m.eb,
      er: m.er,
      ek: m.ek,
      es: m.es,
      eg,
      rings: m.rings,
      bodies: [{ offset: 0, count, tris: m.tris, stuffing: bodies[0]!.stuffing }],
      offsets,
    };
  }
  const pos = new Float64Array(3 * count);
  const ea = new Uint32Array(springs);
  const eb = new Uint32Array(springs);
  const er = new Float64Array(springs);
  const ek = new Float64Array(springs);
  const es = new Uint8Array(springs);
  const eg = new Int32Array(springs);
  const rings: ParticleSystem["rings"] = [];
  const out: ParticleSystem["bodies"] = [];
  let e = 0;
  bodies.forEach((b, bi) => {
    const m = b.model;
    const o = offsets[bi]!;
    pos.set(m.pos, 3 * o);
    for (let i = 0; i < m.er.length; i++, e++) {
      ea[e] = m.ea[i]! + o;
      eb[e] = m.eb[i]! + o;
      er[e] = m.er[i]!;
      ek[e] = m.ek[i]!;
      es[e] = m.es[i]!;
      eg[e] = m.es[i] === 1 ? bi : -1;
    }
    for (const r of m.rings) rings.push({ ids: r.ids.map((id) => id + o), radius: r.radius });
    const tris = new Uint32Array(m.tris.length + (b.tris?.length ?? 0));
    for (let i = 0; i < m.tris.length; i++) tris[i] = m.tris[i]! + o;
    if (b.tris) tris.set(b.tris, m.tris.length);
    out.push({ offset: o, count: m.count, tris, stuffing: b.stuffing });
  });
  for (const l of links) {
    ea[e] = l.a;
    eb[e] = l.b;
    er[e] = l.rest;
    ek[e] = l.k;
    es[e] = 0;
    eg[e] = -1;
    e++;
  }
  return { count, pos, ea, eb, er, ek, es, eg, rings, bodies: out, offsets };
}

/** Run the solver on `system` (positions in place); see the module doc for the steps. */
function solveSystem(system: ParticleSystem, opts: RelaxOptions, w: number, h: number): void {
  const iterations = Math.max(0, Math.floor(num(opts.iterations, 300)));
  const stiffness = clamp01(num(opts.stiffness, 1));
  const keep = 1 - clamp01(num(opts.damping, 0.2));
  const radialK = clamp01(num(opts.radial, 0.3));
  const repulsionK = clamp01(num(opts.repulsion, 0.3));
  const P = system.count;

  // Start positions with seeded jitter (graph nodes first, so a seed jitters them as before).
  const rand = createRandom(num(opts.seed, 1));
  const amp = Math.max(0, num(opts.jitter, 0.02)) * w;
  const pos = system.pos;
  for (let i = 0; i < pos.length; i++) pos[i] = pos[i]! + (rand() * 2 - 1) * amp;
  const old = Float64Array.from(pos);

  const { ea, eb, er, ek, es, eg } = system;
  const m = er.length;
  const half = 0.5 * stiffness;

  // Adjacency (CSR) so repulsion skips directly linked particles.
  const deg = new Uint32Array(P + 1);
  for (let i = 0; i < m; i++) {
    deg[ea[i]! + 1]!++;
    deg[eb[i]! + 1]!++;
  }
  for (let i = 0; i < P; i++) deg[i + 1] = deg[i + 1]! + deg[i]!;
  const adj = new Uint32Array(deg[P]!);
  const fill = deg.slice(0, P);
  for (let i = 0; i < m; i++) {
    adj[fill[ea[i]!]!++] = eb[i]!;
    adj[fill[eb[i]!]!++] = ea[i]!;
  }

  const rings = system.rings;

  // Stuffing, per body: a pressure on its surface (fabric triangles plus the pole's cap) that
  // rises until its fabric is stretched by the target strain on average.
  const B = system.bodies.length;
  const stuffed = system.bodies.map((b) => {
    const grad = b.stuffing > 0 && b.tris.length > 0 ? new Float64Array(3 * b.count) : null;
    return {
      ...b,
      grad,
      volumeSign: grad && signedVolume(pos, b.tris) < 0 ? -1 : 1,
      targetStrain: b.stuffing * STUFFED_STRAIN,
      pressure: 0, // outward step per iteration, in stitch widths
    };
  });
  const strainSum = new Float64Array(B);
  const strainCount = new Float64Array(B);

  // Repulsion grid.
  const r0 = 0.75 * Math.min(w, h);
  const hash = new SpatialHash(P, r0);

  for (let it = 0; it < iterations; it++) {
    // 1. Verlet step (no external forces: motion comes from constraint corrections).
    for (let i = 0; i < pos.length; i++) {
      const p = pos[i]!;
      const v = (p - old[i]!) * keep;
      old[i] = p;
      pos[i] = p + v;
    }

    // 2. Springs.
    for (let pass = 0; pass < 2; pass++) {
      const forward = pass === 0;
      for (let k = 0; k < m; k++) {
        const e = forward ? k : m - 1 - k;
        const a = 3 * ea[e]!;
        const b = 3 * eb[e]!;
        const dx = pos[b]! - pos[a]!;
        const dy = pos[b + 1]! - pos[a + 1]!;
        const dz = pos[b + 2]! - pos[a + 2]!;
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len < 1e-9) continue;
        if (!forward && es[e] === 1) {
          const g = eg[e]!;
          strainSum[g] = strainSum[g]! + (len - er[e]!) / er[e]!;
          strainCount[g]!++;
        }
        const s = (half * ek[e]! * (len - er[e]!)) / len;
        pos[a] = pos[a]! + dx * s;
        pos[a + 1] = pos[a + 1]! + dy * s;
        pos[a + 2] = pos[a + 2]! + dz * s;
        pos[b] = pos[b]! - dx * s;
        pos[b + 1] = pos[b + 1]! - dy * s;
        pos[b + 2] = pos[b + 2]! - dz * s;
      }
    }

    // 3. Radial start-up stabiliser, fading out over the first half.
    const rk = radialK * Math.max(0, 1 - (2 * it) / Math.max(1, iterations));
    if (rk > 0) {
      for (const ring of rings) {
        let cx = 0;
        let cy = 0;
        let cz = 0;
        for (const id of ring.ids) {
          cx += pos[3 * id]!;
          cy += pos[3 * id + 1]!;
          cz += pos[3 * id + 2]!;
        }
        const k = ring.ids.length;
        cx /= k;
        cy /= k;
        cz /= k;
        for (const id of ring.ids) {
          const dx = pos[3 * id]! - cx;
          const dy = pos[3 * id + 1]! - cy;
          const dz = pos[3 * id + 2]! - cz;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d < 1e-9) continue;
          const s = (rk * (ring.radius - d)) / d;
          pos[3 * id] = pos[3 * id]! + dx * s;
          pos[3 * id + 1] = pos[3 * id + 1]! + dy * s;
          pos[3 * id + 2] = pos[3 * id + 2]! + dz * s;
        }
      }
    }

    // 4. Stuffing: integral control of the pressure on the mean stretch of the fabric, so a
    //    ball and a long sausage end up equally firm. Unilateral: it only ever pushes out.
    for (let b = 0; b < B; b++) {
      const body = stuffed[b]!;
      const meanStrain = strainCount[b]! > 0 ? strainSum[b]! / strainCount[b]! : 0;
      strainSum[b] = 0;
      strainCount[b] = 0;
      const grad = body.grad;
      if (!grad) continue;
      body.pressure = Math.min(MAX_PRESSURE, Math.max(0, body.pressure + PRESSURE_GAIN * (body.targetStrain - meanStrain)));
      if (body.pressure <= 0) continue;
      // The volume gradient is the area-weighted outward normal: a uniform pressure.
      volumeGradient(pos, body.tris, grad, body.offset);
      let sum = 0;
      let count = 0;
      for (let i = 0; i < body.count; i++) {
        const g = Math.hypot(grad[3 * i]!, grad[3 * i + 1]!, grad[3 * i + 2]!);
        if (g > 0) {
          sum += g;
          count++;
        }
      }
      if (sum > 1e-12) {
        const scale = (body.pressure * w * body.volumeSign * count) / sum;
        const o = 3 * body.offset;
        for (let i = 0; i < grad.length; i++) pos[o + i] = pos[o + i]! + scale * grad[i]!;
      }
    }

    // 5. Repulsion (every other step is enough and halves its cost).
    if (repulsionK > 0 && (it & 1) === 0) {
      hash.build(pos);
      hash.forPairs(pos, r0, (i, j, dx, dy, dz, d) => {
        for (let k = deg[i]!; k < deg[i + 1]!; k++) if (adj[k] === j) return;
        const s = (0.5 * repulsionK * (r0 - d)) / Math.max(d, 1e-6);
        pos[3 * i] = pos[3 * i]! - dx * s;
        pos[3 * i + 1] = pos[3 * i + 1]! - dy * s;
        pos[3 * i + 2] = pos[3 * i + 2]! - dz * s;
        pos[3 * j] = pos[3 * j]! + dx * s;
        pos[3 * j + 1] = pos[3 * j + 1]! + dy * s;
        pos[3 * j + 2] = pos[3 * j + 2]! + dz * s;
      });
    }
  }
}

/**
 * Mean stretch of the fabric's stitches in a piece stuffed firmly (stuffing 1). Firm
 * amigurumi stuffing visibly stretches the fabric; 8 % rounds the flat increase and decrease
 * discs of a ball into a sphere without blowing a long piece up.
 */
const STUFFED_STRAIN = 0.08;
/** How fast the stuffing pressure follows the stretch error (stitch widths per step per 100 %). */
const PRESSURE_GAIN = 0.05;
/** Upper bound of the stuffing pressure (stitch widths per step), against runaway inflation. */
const MAX_PRESSURE = 0.5;

// ---------------------------------------------------------------------------
// Particle model
// ---------------------------------------------------------------------------

interface Particles {
  /** Number of particles: graph nodes first (particle i = node i), then extras, then the pole. */
  count: number;
  /** Start positions (procedural layout), 3 per particle. */
  pos: Float64Array;
  /** Per node: index of its first extra particle (an INC's second stitch). */
  extraStart: Int32Array;
  /** Per node: number of extra particles (0 for all but multi-stitch nodes). */
  extraCount: Int32Array;
  /** Springs: endpoints, rest length (mm), relative stiffness (0–1), fabric flag. */
  ea: Uint32Array;
  eb: Uint32Array;
  er: Float64Array;
  ek: Float64Array;
  /** 1 for the fabric's own links (yarn path, vertical links, seams), 0 for bending and pole. */
  es: Uint8Array;
  /** Closed rounds: their fabric particles in working order and the radius C / 2π. */
  rings: Array<{ ids: Uint32Array; radius: number }>;
  /** Surface triangles over particles (closed pieces include the pole's cap). */
  tris: Uint32Array;
  /** Per graph row: its fabric particles (no lifts, no MR, no picots) in working order. */
  fabric: number[][];
}

/** Relative stiffness of the pole springs that pull the last round shut. */
const POLE_STIFFNESS = 0.5;

/**
 * Rest distance of two stitches joined by a flat seam, relative to the stitch size: the two
 * layers lie against each other, the joining stitch between them.
 */
const SEAM_GAP = 0.5;

/**
 * Triangles that close a flattened round of `S` stitches (indices 0 … S − 1 in working
 * order): a strip zig-zagging between the two halves, from the fold at the round's start to
 * the fold opposite. Every triangle lists its corners in working order, so the strip is wound
 * like a fan over the round (the pole's cap).
 */
export function seamStrip(S: number): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  let i = 0;
  let j = S - 1;
  while (j - i >= 2) {
    out.push([i, i + 1, j]);
    i++;
    if (j - i >= 2) {
      out.push([i, j - 1, j]);
      j--;
    }
  }
  return out;
}

/**
 * Build the particle model of a graph: particles, springs, closed rings and the surface.
 * See the module doc for what it models and why.
 */
function buildParticles(graph: StitchGraph, finish: Finish, bendingK: number): Particles {
  const nodes = graph.nodes;
  const n = nodes.length;
  const w = graph.gauge.stitchWidthMm;
  const h = graph.gauge.stitchHeightMm;
  const src = graph.positions;

  // Particles per node: a multi-stitch node (INC) gets one particle per fabric stitch.
  const extraStart = new Int32Array(n);
  const extraCount = new Int32Array(n);
  let count = n;
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!;
    const parts = !node.lift && node.code !== "MR" && node.span > 1 ? Math.round(node.span) : 1;
    extraStart[i] = count;
    extraCount[i] = parts - 1;
    count += parts - 1;
  }
  /** Particle `k` (0-based, clamped) of node `i`. */
  const part = (i: number, k: number): number => {
    const e = extraCount[i]!;
    const kk = Math.min(e, Math.max(0, Math.floor(k)));
    return kk === 0 ? i : extraStart[i]! + kk - 1;
  };
  const partsOf = (i: number): number[] => {
    const out = [i];
    for (let k = 0; k < extraCount[i]!; k++) out.push(extraStart[i]! + k);
    return out;
  };

  // Graph rows by the document row index their nodes carry (instruction rows have no graph row).
  const graphRowOf = new Map(graph.rows.map((r, i) => [r.rowIndex, i]));

  // Fabric particles of every row (no lifts, no MR, no picots), in working order.
  const fabric = graph.rows.map((r) => {
    const ids: number[] = [];
    for (let id = r.firstNode; id < r.firstNode + r.nodeCount; id++) {
      if (isFabricNode(nodes[id]!)) ids.push(...partsOf(id));
    }
    return ids;
  });
  const lastClosed = graph.rows.length > 0 && graph.rows[graph.rows.length - 1]!.closed;
  const lastRing = finish !== "open" && lastClosed ? fabric[fabric.length - 1] : undefined;
  const pole = finish === "gather" && lastRing && lastRing.length >= 3 ? count++ : -1;
  // A flat seam joins the last round's two halves; it needs two stitches on each side.
  const seam = finish === "flat" && lastRing && lastRing.length >= 4 ? lastRing : undefined;
  const seamRow = seam ? graph.rows.length - 1 : -1;

  // Start positions: nodes as laid out; the stitches of a multi-stitch node spread along the
  // row around the node's position; the pole just beyond the last round's centre.
  const pos = new Float64Array(3 * count);
  pos.set(src.subarray(0, 3 * n));
  for (let i = 0; i < n; i++) {
    const e = extraCount[i]!;
    if (e === 0) continue;
    const a = i > 0 && nodes[i - 1]!.rowIndex === nodes[i]!.rowIndex ? i - 1 : i;
    const b = i + 1 < n && nodes[i + 1]!.rowIndex === nodes[i]!.rowIndex ? i + 1 : i;
    let tx = src[3 * b]! - src[3 * a]!;
    let ty = src[3 * b + 1]! - src[3 * a + 1]!;
    let tz = src[3 * b + 2]! - src[3 * a + 2]!;
    const tl = Math.hypot(tx, ty, tz);
    if (tl < 1e-9) {
      tx = 1;
      ty = 0;
      tz = 0;
    } else {
      tx /= tl;
      ty /= tl;
      tz /= tl;
    }
    for (let k = 0; k <= e; k++) {
      const p = part(i, k);
      const o = (k - e / 2) * w;
      pos[3 * p] = src[3 * i]! + o * tx;
      pos[3 * p + 1] = src[3 * i + 1]! + o * ty;
      pos[3 * p + 2] = src[3 * i + 2]! + o * tz;
    }
  }

  // Springs.
  const ea: number[] = [];
  const eb: number[] = [];
  const er: number[] = [];
  const ek: number[] = [];
  const es: number[] = [];
  const seen = new Set<number>();
  /** `fabric`: a stitch-to-stitch link of the fabric itself (its stretch is the stuffing's gauge). */
  const spring = (a: number, b: number, rest: number, k: number, fabric = true) => {
    if (a === b) return;
    const key = a < b ? a * count + b : b * count + a;
    if (seen.has(key)) return;
    seen.add(key);
    ea.push(a);
    eb.push(b);
    er.push(rest);
    ek.push(k);
    es.push(fabric ? 1 : 0);
  };

  // The stitches of a multi-stitch node sit side by side.
  for (let i = 0; i < n; i++) for (let k = 0; k < extraCount[i]!; k++) spring(part(i, k), part(i, k + 1), w, 1);

  // Vertical links (dominate the shape, so they come first). With `parentSlots` each fabric
  // stitch is linked to the very slot particle(s) it was worked into.
  const parentsOfPart = new Map<number, number[]>();
  for (const node of nodes) {
    const slots = node.parentSlots;
    const hc = node.height > 0 ? node.height : h;
    if (slots && slots.length > 0) {
      const mine = partsOf(node.id);
      const m = slots.length;
      mine.forEach((c, i) => {
        const list: number[] = [];
        slots.forEach((s, j) => {
          const q = part(s.node, s.slot);
          // A stitch of a stitch group leans from the shared slot by its place in the group.
          const dx = LEG_LEAN * (i - (mine.length - 1) / 2 - (j - (m - 1) / 2) + (node.lean ?? 0)) * w;
          // Into the magic ring: the first round needs at least its own polygon's radius,
          // else the ring pulls it in and its stitches buckle out of the plane.
          const ringRadius =
            nodes[s.node]!.code === "MR" ? w / (2 * Math.sin(Math.PI / Math.max(3, fabric[graphRowOf.get(node.rowIndex)!]!.length))) : 0;
          spring(q, c, Math.max(ringRadius, Math.sqrt(hc * hc + dx * dx)), 1);
          if (!list.includes(q)) list.push(q);
        });
        parentsOfPart.set(c, list);
      });
    }
  }
  for (const e of graph.edges) {
    if (e.kind !== "parent" || nodes[e.b]!.parentSlots) continue;
    // A graph without slot information: link the first particles, as the graph does.
    spring(e.a, e.b, e.restLength, 1);
    const list = parentsOfPart.get(e.b) ?? [];
    list.push(e.a);
    parentsOfPart.set(e.b, list);
  }

  // Yarn path: from the last stitch of a node to the first stitch of the next.
  for (const e of graph.edges) {
    if (e.kind !== "prev") continue;
    const A = nodes[e.a]!;
    const B = nodes[e.b]!;
    // The step from one round into the next: in the piece the yarn there only carries
    // tension, and the stitch is held by its parent and the round's seam. As a spring at the
    // procedural layout's distance it shears the seam and warps flat discs into a saddle.
    if (A.rowIndex !== B.rowIndex && !A.lift && !B.lift && graph.rows[graphRowOf.get(A.rowIndex)!]!.closed && graph.rows[graphRowOf.get(B.rowIndex)!]!.closed) {
      continue;
    }
    let rest = e.restLength;
    if (!A.lift && !B.lift && A.rowIndex === B.rowIndex) {
      // Span-based rest length: each of A's and B's particles is one stitch wide.
      rest -= ((extraCount[e.a]! > 0 ? A.span - 1 : 0) + (extraCount[e.b]! > 0 ? B.span - 1 : 0)) * (w / 2);
    }
    spring(part(e.a, Infinity), e.b, rest, 1);
  }

  // Seam of every closed round: its last stitch sits next to its first.
  graph.rows.forEach((r, ri) => {
    const f = fabric[ri]!;
    if (r.closed && f.length >= 3) spring(f[f.length - 1]!, f[0]!, w, 1);
  });

  // Bending along the rows: second neighbours at the chord of the row's own circle.
  if (bendingK > 0) {
    graph.rows.forEach((r, ri) => {
      const f = fabric[ri]!;
      const S = f.length;
      const ring = r.closed && S >= 4;
      // Closed rounds bend to their own circle, flat rows stay straight; a round worked along
      // or around a foundation chain turns sharply at the chain's ends, so it is left out, as
      // is a round flattened into a seam (it folds sharply at both ends).
      if (!ring && (r.type !== "row" || r.kind === "ring")) return;
      if (ri === seamRow || r.around) return;
      const rest = ring ? 2 * w * Math.cos(Math.PI / S) : 2 * w;
      const last = ring ? S : S - 2;
      for (let k = 0; k < last; k++) spring(f[k]!, f[(k + 2) % S]!, rest, bendingK, false);
    });
  }

  // The pole pulls the last round shut, like the magic ring at the start.
  if (pole >= 0) {
    const f = lastRing!;
    let cx = 0, cy = 0, cz = 0;
    for (const id of f) {
      cx += pos[3 * id]! / f.length;
      cy += pos[3 * id + 1]! / f.length;
      cz += pos[3 * id + 2]! / f.length;
    }
    pos[3 * pole] = cx;
    pos[3 * pole + 1] = cy + 0.5 * h;
    pos[3 * pole + 2] = cz;
    const rest = Math.min(h, w / (2 * Math.sin(Math.PI / f.length)));
    for (const id of f) spring(pole, id, rest, POLE_STIFFNESS, false);
  }

  // The flat seam: the k-th stitch of the last round is crocheted to its k-th from the end,
  // both layers lying against each other.
  if (seam) {
    const S = seam.length;
    const rest = SEAM_GAP * Math.min(w, h);
    const half = Math.floor(S / 2);
    for (let k = 0; k < half; k++) spring(seam[k]!, seam[S - 1 - k]!, rest, 1, false);
    // The seam runs straight: the row worked through both layers resists bending in its own
    // plane, as a strip of fabric does. Second-neighbour springs alone only resist kinks (the
    // seam then curls into a U where the narrower piece below holds its ends in), so each
    // half also gets springs at 2, 4, 8 … stitches at the straight distance.
    if (bendingK > 0) {
      for (let j = 2; j < half; j *= 2) {
        for (let k = 0; k + j < half; k++) {
          spring(seam[k]!, seam[k + j]!, j * w, bendingK, false);
          spring(seam[S - 1 - k]!, seam[S - 1 - k - j]!, j * w, bendingK, false);
        }
      }
    }
  }

  // Closed rounds for the radial stabiliser (not a round that is flattened into a seam, nor
  // an oval round: its target would be a circle).
  const oval = ovalRounds(graph);
  const rings = graph.rows
    .map((r, ri) => ({ r, ri, ids: fabric[ri]! }))
    .filter(({ r, ri, ids }) => r.closed && ids.length >= 3 && ri !== seamRow && !oval[ri])
    .map(({ r, ids }) => ({ ids: Uint32Array.from(ids), radius: (r.widthStitches * w) / (2 * Math.PI) }));

  // Surface: zip every row's stitches to the stitches they are worked into (as the graph's
  // triangulation, per particle), plus the pole's cap.
  const tris: number[] = [];
  const nodeOfParticle = new Int32Array(count).fill(-1);
  for (let i = 0; i < n; i++) {
    nodeOfParticle[i] = i;
    for (let k = 0; k < extraCount[i]!; k++) nodeOfParticle[extraStart[i]! + k] = i;
  }
  const nodeOf = (p: number): number => nodeOfParticle[p]!;
  graph.rows.forEach((r, ri) => {
    const row = fabric[ri]!;
    // Stitches worked into another part (`from`) have no parents here: the surface is not
    // zipped across them (the joined model links them to the other part).
    const fromBefore = new Int32Array(row.length + 1);
    let anyFrom = false;
    row.forEach((p, k) => {
      const isFrom = nodes[nodeOf(p)]?.joined === "from";
      anyFrom ||= isFrom;
      fromBefore[k + 1] = fromBefore[k]! + (isFrom ? 1 : 0);
    });
    const at = new Map<number, number>();
    row.forEach((p, k) => at.set(p, k));
    const gapFree = (c1: number, c2: number) => {
      if (!anyFrom) return true;
      const i = at.get(c1)!;
      const j = at.get(c2)!;
      if (i < j) return fromBefore[j]! - fromBefore[i + 1]! === 0;
      return fromBefore[row.length]! - fromBefore[i + 1]! + fromBefore[j]! === 0;
    };
    const children = row.filter((c) => (parentsOfPart.get(c)?.length ?? 0) > 0);
    if (children.length === 0) return;
    const flip = r.direction === -1;
    const tri = (a: number, b: number, c: number) => {
      if (a === b || b === c || a === c) return;
      if (flip) tris.push(a, c, b);
      else tris.push(a, b, c);
    };
    const zip = (c1: number, c2: number) => {
      const p1 = parentsOfPart.get(c1)!;
      const p2 = parentsOfPart.get(c2)!;
      const lastP = p1[p1.length - 1]!;
      const firstP = p2[0]!;
      tri(c1, lastP, c2);
      if (firstP !== lastP) tri(c2, lastP, firstP);
    };
    for (let i = 0; i < children.length; i++) {
      const c = children[i]!;
      const ps = parentsOfPart.get(c)!;
      for (let k = 0; k + 1 < ps.length; k++) tri(c, ps[k]!, ps[k + 1]!);
      if (i + 1 < children.length && gapFree(c, children[i + 1]!)) zip(c, children[i + 1]!);
    }
    const ringOk = r.kind === "ring" || new Set(children.flatMap((c) => parentsOfPart.get(c)!)).size > 2;
    if (r.closed && children.length > 2 && ringOk && gapFree(children[children.length - 1]!, children[0]!)) {
      zip(children[children.length - 1]!, children[0]!);
    }
  });
  if (pole >= 0) {
    const f = lastRing!;
    const flip = graph.rows[graph.rows.length - 1]!.direction === -1;
    for (let k = 0; k < f.length; k++) {
      const a = f[k]!;
      const b = f[(k + 1) % f.length]!;
      if (flip) tris.push(pole, b, a);
      else tris.push(pole, a, b);
    }
  }
  if (finish === "join") {
    // The last round sewn onto the chain ring: close the surface between them, and hold every
    // pair the strip joins together like the stitches of a seam.
    const lastRow = fabric[fabric.length - 1]!;
    const firstRow = fabric[0]!;
    if (lastRow.length >= 3 && firstRow.length >= 3) {
      const strip = joinStrip(lastRow, firstRow, tris);
      const lastSet = new Set(lastRow);
      const rest = SEAM_GAP * Math.min(w, h);
      for (let t = 0; t < strip.length; t += 3) {
        const tri = [strip[t]!, strip[t + 1]!, strip[t + 2]!];
        tris.push(...tri);
        for (let k = 0; k < 3; k++) {
          const a = tri[k]!, b = tri[(k + 1) % 3]!;
          if (lastSet.has(a) !== lastSet.has(b)) spring(a, b, rest, 1, false);
        }
      }
    }
  }
  if (seam) {
    // Close the surface across the seam (a strip between the halves, wound like the pole's cap).
    const flip = graph.rows[seamRow]!.direction === -1;
    for (const [a, b, c] of seamStrip(seam.length)) {
      if (flip) tris.push(seam[a]!, seam[c]!, seam[b]!);
      else tris.push(seam[a]!, seam[b]!, seam[c]!);
    }
  }

  return {
    count,
    pos,
    extraStart,
    extraCount,
    ea: Uint32Array.from(ea),
    eb: Uint32Array.from(eb),
    er: Float64Array.from(er),
    ek: Float64Array.from(ek),
    es: Uint8Array.from(es),
    rings,
    tris: Uint32Array.from(tris),
    fabric,
  };
}

/** A finite number, else the default (NaN / ±Infinity / undefined options fall back). */
function num(x: number | undefined, fallback: number): number {
  return typeof x === "number" && Number.isFinite(x) ? x : fallback;
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/** Signed volume enclosed by the triangles (divergence theorem). */
export function signedVolume(pos: Float64Array, tris: Uint32Array): number {
  let v = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = 3 * tris[t]!;
    const b = 3 * tris[t + 1]!;
    const c = 3 * tris[t + 2]!;
    v +=
      pos[a]! * (pos[b + 1]! * pos[c + 2]! - pos[b + 2]! * pos[c + 1]!) +
      pos[a + 1]! * (pos[b + 2]! * pos[c]! - pos[b]! * pos[c + 2]!) +
      pos[a + 2]! * (pos[b]! * pos[c + 1]! - pos[b + 1]! * pos[c]!);
  }
  return v / 6;
}

/**
 * Volume and its gradient with respect to every node position (written into `grad`, whose
 * entry i is particle `offset + i`; the triangles use global indices).
 */
function volumeGradient(pos: Float64Array, tris: Uint32Array, grad: Float64Array, offset = 0): number {
  grad.fill(0);
  let v = 0;
  const o = 3 * offset;
  const limit = grad.length;
  for (let t = 0; t < tris.length; t += 3) {
    const a = 3 * tris[t]!;
    const b = 3 * tris[t + 1]!;
    const c = 3 * tris[t + 2]!;
    if (offset !== 0 || limit < pos.length) {
      // A body of a system: its own triangles may reach particles of another body (joins);
      // only its own particles are pushed.
      volumeGradientTriangle(pos, a, b, c, grad, o);
      continue;
    }
    const ax = pos[a]!, ay = pos[a + 1]!, az = pos[a + 2]!;
    const bx = pos[b]!, by = pos[b + 1]!, bz = pos[b + 2]!;
    const cx = pos[c]!, cy = pos[c + 1]!, cz = pos[c + 2]!;
    // ∂V/∂a = (b × c)/6, ∂V/∂b = (c × a)/6, ∂V/∂c = (a × b)/6
    const bcx = by * cz - bz * cy, bcy = bz * cx - bx * cz, bcz = bx * cy - by * cx;
    const cax = cy * az - cz * ay, cay = cz * ax - cx * az, caz = cx * ay - cy * ax;
    const abx = ay * bz - az * by, aby = az * bx - ax * bz, abz = ax * by - ay * bx;
    v += ax * bcx + ay * bcy + az * bcz;
    grad[a] = grad[a]! + bcx / 6;
    grad[a + 1] = grad[a + 1]! + bcy / 6;
    grad[a + 2] = grad[a + 2]! + bcz / 6;
    grad[b] = grad[b]! + cax / 6;
    grad[b + 1] = grad[b + 1]! + cay / 6;
    grad[b + 2] = grad[b + 2]! + caz / 6;
    grad[c] = grad[c]! + abx / 6;
    grad[c + 1] = grad[c + 1]! + aby / 6;
    grad[c + 2] = grad[c + 2]! + abz / 6;
  }
  return v / 6;
}

/** One triangle's share of the volume gradient, for the corners in `[o, o + grad.length)`. */
function volumeGradientTriangle(pos: Float64Array, a: number, b: number, c: number, grad: Float64Array, o: number): void {
  const ax = pos[a]!, ay = pos[a + 1]!, az = pos[a + 2]!;
  const bx = pos[b]!, by = pos[b + 1]!, bz = pos[b + 2]!;
  const cx = pos[c]!, cy = pos[c + 1]!, cz = pos[c + 2]!;
  const put = (at: number, x: number, y: number, z: number) => {
    const i = at - o;
    if (i < 0 || i >= grad.length) return;
    grad[i] = grad[i]! + x / 6;
    grad[i + 1] = grad[i + 1]! + y / 6;
    grad[i + 2] = grad[i + 2]! + z / 6;
  };
  put(a, by * cz - bz * cy, bz * cx - bx * cz, bx * cy - by * cx);
  put(b, cy * az - cz * ay, cz * ax - cx * az, cx * ay - cy * ax);
  put(c, ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
}

/**
 * Dense spatial hash (counting sort into a fixed table): build O(n), neighbour query over the
 * 27 surrounding cells. Hash collisions only cost time, never correctness.
 */
class SpatialHash {
  private readonly size: number;
  private readonly mask: number;
  private readonly inv: number;
  private readonly start: Int32Array;
  private readonly entries: Int32Array;
  private readonly cellOf: Int32Array;

  constructor(
    private readonly n: number,
    cell: number,
  ) {
    let size = 16;
    while (size < 2 * n) size *= 2;
    this.size = size;
    this.mask = size - 1;
    this.inv = 1 / cell;
    this.start = new Int32Array(this.size + 1);
    this.entries = new Int32Array(n);
    this.cellOf = new Int32Array(n);
  }

  private key(xi: number, yi: number, zi: number): number {
    const hsh = Math.imul(xi, 92837111) ^ Math.imul(yi, 689287499) ^ Math.imul(zi, 283923481);
    return hsh & this.mask;
  }

  build(pos: Float64Array): void {
    this.start.fill(0);
    for (let i = 0; i < this.n; i++) {
      const k = this.key(
        Math.floor(pos[3 * i]! * this.inv),
        Math.floor(pos[3 * i + 1]! * this.inv),
        Math.floor(pos[3 * i + 2]! * this.inv),
      );
      this.cellOf[i] = k;
      this.start[k]!++;
    }
    let sum = 0;
    for (let k = 0; k < this.size; k++) {
      sum += this.start[k]!;
      this.start[k] = sum;
    }
    this.start[this.size] = sum;
    for (let i = 0; i < this.n; i++) this.entries[--this.start[this.cellOf[i]!]!] = i;
  }

  /** Calls `fn(i, j, dx, dy, dz, d)` for each pair i < j closer than `radius` (d = |pj − pi|). */
  forPairs(
    pos: Float64Array,
    radius: number,
    fn: (i: number, j: number, dx: number, dy: number, dz: number, d: number) => void,
  ): void {
    const r2 = radius * radius;
    for (let i = 0; i < this.n; i++) {
      const px = pos[3 * i]!;
      const py = pos[3 * i + 1]!;
      const pz = pos[3 * i + 2]!;
      const xi = Math.floor(px * this.inv);
      const yi = Math.floor(py * this.inv);
      const zi = Math.floor(pz * this.inv);
      // Two of the 27 cells may share a bucket; the pair is then visited twice, which only
      // doubles a tiny push and stays deterministic — cheaper than de-duplicating buckets.
      for (let ox = -1; ox <= 1; ox++)
        for (let oy = -1; oy <= 1; oy++)
          for (let oz = -1; oz <= 1; oz++) {
            const k = this.key(xi + ox, yi + oy, zi + oz);
            for (let e = this.start[k]!; e < this.start[k + 1]!; e++) {
              const j = this.entries[e]!;
              if (j <= i) continue;
              const dx = pos[3 * j]! - px;
              const dy = pos[3 * j + 1]! - py;
              const dz = pos[3 * j + 2]! - pz;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 < r2) fn(i, j, dx, dy, dz, Math.sqrt(d2));
            }
          }
    }
  }
}

// ---------------------------------------------------------------------------
// Canonical pose
// ---------------------------------------------------------------------------

/**
 * Rotate and translate positions in place: round axis (sum of the closed rounds' oriented
 * normals) → +Y, and for an oval start its foundation chain → +X; for flat pieces the fabric
 * normal → +Z and row growth → +Y. Then centre on the Y axis and put the lowest point on y = 0.
 */
export function canonicalPose(graph: StitchGraph, others: readonly Float64Array[] = []): void {
  const pos = graph.positions;
  const n = graph.nodes.length;
  if (n === 0) return;
  const all = [pos, ...others];
  /** Every point of every array (`others` carry their own length). */
  const each = (fn: (a: Float64Array, i: number) => void) => {
    for (const a of all) for (let i = 0; i + 2 < a.length; i += 3) fn(a, i);
  };

  const closedRows = graph.rows.filter((r) => r.closed);
  if (closedRows.length > 0) {
    let ax = 0, ay = 0, az = 0;
    for (const r of closedRows) {
      const ids: number[] = [];
      for (let id = r.firstNode; id < r.firstNode + r.nodeCount; id++) {
        if (isFabricNode(graph.nodes[id]!)) ids.push(id);
      }
      const nrm = newellNormal(pos, ids);
      // The layout winds rounds so that their Newell normal points along the growth axis.
      ax += nrm[0];
      ay += nrm[1];
      az += nrm[2];
    }
    for (const a of all) rotateInto(a, [ax, ay, az], [0, 1, 0]);
    // An oval start: turn about Y so that its foundation chain runs along +X (the oval's
    // length is then the width).
    const around = graph.rows.findIndex((r) => r.around);
    if (around > 0) {
      const chain = graph.rows[around - 1]!;
      const a = chain.firstNode;
      const b = chain.firstNode + chain.nodeCount - 1;
      const ux = pos[3 * b]! - pos[3 * a]!;
      const uz = pos[3 * b + 2]! - pos[3 * a + 2]!;
      const l = Math.hypot(ux, uz);
      if (l > 1e-9) {
        const cs = ux / l, sn = uz / l;
        each((p, i) => {
          const x = p[i]!, z = p[i + 2]!;
          p[i] = cs * x + sn * z;
          p[i + 2] = -sn * x + cs * z;
        });
      }
    }
  } else {
    // Flat piece: fabric normal → +Z, then the rows' working direction → +X. Rows then grow
    // along ±Y (+Y for consistently wound fabric), whatever the outline of the piece.
    const t = graph.triangles;
    if (t.length > 0) {
      let nx = 0, ny = 0, nz = 0;
      for (let k = 0; k < t.length; k += 3) {
        const c = triNormal(pos, t[k]!, t[k + 1]!, t[k + 2]!);
        nx += c[0];
        ny += c[1];
        nz += c[2];
      }
      for (const a of all) rotateInto(a, [nx, ny, nz], [0, 0, 1]);
    }
    const u = workingDirection(graph);
    if (t.length > 0) {
      if (u[0] * u[0] + u[1] * u[1] > 1e-12) {
        // Rotate about Z so that the working direction points along +X.
        const ang = -Math.atan2(u[1], u[0]);
        const cs = Math.cos(ang), sn = Math.sin(ang);
        each((p, i) => {
          const x = p[i]!, y = p[i + 1]!;
          p[i] = cs * x - sn * y;
          p[i + 1] = sn * x + cs * y;
        });
      }
    } else {
      for (const a of all) rotateInto(a, u, [1, 0, 0]);
    }
  }

  // Centre on the Y axis and rest on y = 0 — all arrays together (a joined piece as a whole).
  let minX = Infinity, maxX = -Infinity, minY = Infinity, minZ = Infinity, maxZ = -Infinity;
  each((p, i) => {
    minX = Math.min(minX, p[i]!);
    maxX = Math.max(maxX, p[i]!);
    minY = Math.min(minY, p[i + 1]!);
    minZ = Math.min(minZ, p[i + 2]!);
    maxZ = Math.max(maxZ, p[i + 2]!);
  });
  const ox = (minX + maxX) / 2, oz = (minZ + maxZ) / 2;
  each((p, i) => {
    p[i] = p[i]! - ox;
    p[i + 1] = p[i + 1]! - minY;
    p[i + 2] = p[i + 2]! - oz;
  });
}

/**
 * Mean working direction of the rows: the sum of in-row steps between neighbouring stitches
 * (turning chains and MR left out), each row counted in its own direction so that turned rows
 * add up instead of cancelling.
 */
function workingDirection(graph: StitchGraph): [number, number, number] {
  const pos = graph.positions;
  let x = 0, y = 0, z = 0;
  for (const row of graph.rows) {
    let prev = -1;
    for (let id = row.firstNode; id < row.firstNode + row.nodeCount; id++) {
      const node = graph.nodes[id]!;
      if (!isFabricNode(node)) continue;
      if (prev >= 0) {
        x += row.direction * (pos[3 * id]! - pos[3 * prev]!);
        y += row.direction * (pos[3 * id + 1]! - pos[3 * prev + 1]!);
        z += row.direction * (pos[3 * id + 2]! - pos[3 * prev + 2]!);
      }
      prev = id;
    }
  }
  return [x, y, z];
}

/** Newell's method: area-weighted normal of a (non-planar) closed polygon. */
export function newellNormal(pos: Float64Array, ids: readonly number[]): [number, number, number] {
  let x = 0, y = 0, z = 0;
  for (let k = 0; k < ids.length; k++) {
    const a = 3 * ids[k]!;
    const b = 3 * ids[(k + 1) % ids.length]!;
    x += (pos[a + 1]! - pos[b + 1]!) * (pos[a + 2]! + pos[b + 2]!);
    y += (pos[a + 2]! - pos[b + 2]!) * (pos[a]! + pos[b]!);
    z += (pos[a]! - pos[b]!) * (pos[a + 1]! + pos[b + 1]!);
  }
  return [x, y, z];
}

function triNormal(pos: Float64Array, i: number, j: number, k: number): [number, number, number] {
  const a = 3 * i, b = 3 * j, c = 3 * k;
  const ux = pos[b]! - pos[a]!, uy = pos[b + 1]! - pos[a + 1]!, uz = pos[b + 2]! - pos[a + 2]!;
  const vx = pos[c]! - pos[a]!, vy = pos[c + 1]! - pos[a + 1]!, vz = pos[c + 2]! - pos[a + 2]!;
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/** Rotate all positions by the minimal rotation taking direction `from` onto `to` (unit). */
function rotateInto(pos: Float64Array, from: [number, number, number], to: [number, number, number]): void {
  const len = Math.hypot(from[0], from[1], from[2]);
  if (len < 1e-12) return;
  const f = [from[0] / len, from[1] / len, from[2] / len] as const;
  const c = f[0] * to[0] + f[1] * to[1] + f[2] * to[2];
  let kx = f[1] * to[2] - f[2] * to[1];
  let ky = f[2] * to[0] - f[0] * to[2];
  let kz = f[0] * to[1] - f[1] * to[0];
  let s = Math.hypot(kx, ky, kz);
  const ang = Math.atan2(s, c);
  if (s < 1e-9) {
    if (c > 0) return; // already aligned
    // Opposite: rotate 180° about any axis perpendicular to `to`.
    const alt = Math.abs(to[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    kx = alt[1]! * to[2] - alt[2]! * to[1];
    ky = alt[2]! * to[0] - alt[0]! * to[2];
    kz = alt[0]! * to[1] - alt[1]! * to[0];
    s = Math.hypot(kx, ky, kz);
  }
  kx /= s;
  ky /= s;
  kz /= s;
  const cs = Math.cos(ang), sn = Math.sin(ang), t = 1 - cs;
  // Rodrigues rotation matrix.
  const m00 = cs + kx * kx * t, m01 = kx * ky * t - kz * sn, m02 = kx * kz * t + ky * sn;
  const m10 = ky * kx * t + kz * sn, m11 = cs + ky * ky * t, m12 = ky * kz * t - kx * sn;
  const m20 = kz * kx * t - ky * sn, m21 = kz * ky * t + kx * sn, m22 = cs + kz * kz * t;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!;
    pos[i] = m00 * x + m01 * y + m02 * z;
    pos[i + 1] = m10 * x + m11 * y + m12 * z;
    pos[i + 2] = m20 * x + m21 * y + m22 * z;
  }
}
