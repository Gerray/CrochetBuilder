/**
 * Assembled scene (format v2 `assembly`): where every part instance, safety eye and
 * embroidered detail sits when the parts of a pattern are put together.
 *
 * Input: the document's parts and placements, plus the relaxed model of every part (each in
 * its canonical pose, see `relax`). Output: a rigid transform per drawn part instance, eye
 * and embroidery positions, and findings for placements that cannot be resolved. Plain
 * numbers only — the app turns the transforms into Three.js matrices.
 *
 * Rules (see docs/FORMAT.md, "Assembly"):
 *   - Root: a part that is not attached anywhere stays in its own pose (identity). Among
 *     several such parts the main one is the one something is attached to, then the largest
 *     (most stitches), then the first. Other unattached parts (with whatever is attached to
 *     them), parts in a cycle and parts without a usable placement are set beside the main
 *     group, left to right, so nothing disappears.
 *   - Attaching: an attached part is sewn on with its LAST row (the open end, flat seam or
 *     gathered end). The centre of that row goes to the placement's anchor on the target,
 *     sunk in (at most a yarn diameter) by the sagitta of the target's curvature across the round,
 *     or the measured gap under the rim where that is smaller, so the rim
 *     closes up with the surface; the part's growth axis (+Y in its pose, first row → last
 *     row) points into the target, so the part sticks out along the outward normal.
 *   - Roll around that axis: a part with an open or gathered end turns its own front
 *     (angle 0 of its last round) towards the target's front (as far as it can: projected
 *     onto the plane across the axis; when the part sits right at the target's front, its
 *     front turns up along the target's axis instead). A flat-finished part (or a piece
 *     worked in rows) lays its seam along the target's round (tangent, "horizontal"), with
 *     its face towards the target's front.
 *   - Pulling over (`cover`, a helmet, a cap): the part keeps the target's axis — its first
 *     round over the target's start (magic ring), its last round round the target, centred
 *     between the placement's row and the next — and turns about that axis so its front
 *     (angle 0 of its last round) faces the target's angle `angle` there. Where it is too
 *     small for the target it stretches over it: its stitches move outwards until they clear
 *     the target's surface (`PartInstance.drape`). Copies, mirroring and groups work as for
 *     attaching.
 *   - A ring (finish `join`) that is not sewn onto anything stands up with its hole towards the
 *     viewer and its front (angle 0) at the top.
 *   - Patches (`isPatch`: an open piece much flatter than wide - a yolk, a face patch) lie on
 *     the surface they are sewn to: every stitch moves along the sewing axis onto the surface
 *     (`PartInstance.drape`), and their front (angle 0) points up along the target's axis, so
 *     angles on a patch read like a clock face seen from outside (0 top, 90 right, 180 bottom).
 *   - "Up along the target's axis" is the axis turned towards the real up: on a target that
 *     hangs upside down (a head worked from the top, sewn on with its last round) it is the
 *     other way round than the target's own growth axis. (Its angles still count in its own
 *     pose, see docs/FORMAT.md: turned the right way up, its right and left are swapped.)
 *   - The front of a part at a row is the front of that round, or — for a row that is no
 *     round or a round of fewer than 12 stitches (a magic ring, a closing round) — of the
 *     nearest round with 12 or more: a small round's first stitch is a poor guide.
 *   - Facing the viewer (`faceFront`): the scene turns so that the middle of all eyes on the
 *     main group looks at the viewer (a pair, or each eye a placement of its own).
 *   - A placement on the target's LAST row (an open or gathered end: the head on top of the
 *     body) is centred on that end, along the target's axis; its angle only sets the roll.
 *   - Copies: the attach placements of a part apply to its copies in document order (the
 *     first placement to copy 1, the second to copy 2 …). A part with quantity ≥ 2 and only
 *     ONE placement gets its second copy mirrored automatically: same row, angle → −angle
 *     (ears, arms, legs). Further copies without a placement are not drawn. Copy k of an
 *     attached part goes onto copy k of its target when the target has that copy (hands on
 *     both arms), else onto copy 1.
 *   - Crocheted together (`opts.joined`, parts joined by `StitchOp.from` / `.through`): the
 *     copies of a joined component are drawn where the joint relaxation put them, moving
 *     rigidly with the component's root. The root is placed like any part — sewn on by its
 *     placement (a tail with its branches sewn onto a body), or a group of its own. The other
 *     copies of the component (followers) take no placement: a part's placements go, in
 *     order, to its copies that are not followers (`placeableCopies`, the third leg of a part
 *     ×3 whose first two are joined); a placement left over for a part with followers is
 *     dropped (finding `JOINED`, the join decides). Other parts are attached to joined
 *     copies, and eyes set on them, as usual, on their joined models.
 *   - Eyes: two eyes `spacing` stitches apart along the row, i.e. at angle ± (spacing / 2)
 *     stitches (one eye when the spacing is 0 or missing), on copy 1 of the target. The eye's
 *     centre lies on the surface — half its diameter is sunk in. Embroidery: one mark.
 *
 * Pure functions, no UI or framework imports; deterministic.
 */

import { placementAnchor, placesPart, type EmbroideryShape, type Placement, type Vec3 } from "./assembly.js";
import { isFabricNode, type GraphRow, type StitchGraph } from "./graph.js";
import { placeableCopies } from "./join.js";
import type { JoinedComponent, JoinedPart } from "./joined.js";
import type { Finish } from "./schema.js";

/** Row-major 3×3 rotation matrix: `m[3 * row + col]`. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** A rotation followed by a translation (mm): world = rotation · local + translation. */
export interface RigidTransform {
  rotation: Mat3;
  translation: Vec3;
}

export const IDENTITY_TRANSFORM: RigidTransform = Object.freeze({
  rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  translation: [0, 0, 0],
}) as RigidTransform;

/** What `composeAssembly` needs of a part's model (an engine `Model` satisfies it). */
export interface AssemblyPartModel {
  /** Relaxed graph in canonical pose. */
  graph: StitchGraph;
  /** How the last round was finished (`Model.finish`). */
  finish?: Finish;
}

/** The parts of the document as the assembly sees them (a `BuilderExport` satisfies it). */
export interface AssemblyDocument {
  parts: ReadonlyArray<{ id?: string | undefined; quantity: number }>;
  assembly?: readonly Placement[] | undefined;
}

export interface PartInstance {
  /** Index into `doc.parts`. */
  part: number;
  /** 0-based copy of the part (quantity ×2 → copies 0 and 1). */
  copy: number;
  /** The placement that put it there (attached parts only). */
  placement?: string;
  /** This copy mirrors another one (angle → −angle). */
  mirrored: boolean;
  /**
   * `true` for the main part and everything attached to it (directly or through other
   * parts); `false` for parts set beside the scene (not attached, in a cycle, or attached
   * to a group that is not the main one — see `group`).
   */
  placed: boolean;
  /** Index of the group (main group 0): a root part and everything attached to it. */
  group: number;
  /**
   * Crocheted onto other parts: drawn with its joined model (`ComposeOptions.joined`), whose
   * positions are in the component's common frame — not with the part's own model.
   */
  joined?: true;
  transform: RigidTransform;
  /**
   * A flat piece sewn on flat (a patch: open, much wider than deep, see `isPatch`) lies on the
   * target's surface instead of standing stiff across it: per node of its model (3 numbers
   * each, world mm), the offset along the sewing axis that puts it on the surface. A part
   * pulled over another (`cover`) that is too small for it has the outward offsets that let it
   * clear the target. Drawn positions are `transform(p) + drape[node]`.
   */
  drape?: Float32Array;
}

export interface EyeInstance {
  /** Placement id. */
  placement: string;
  /** Centre of the eye, mm, world. It lies on the surface (half the eye is sunk). */
  position: Vec3;
  /** Outward unit normal of the surface there. */
  normal: Vec3;
  /** Diameter in mm. */
  diameter: number;
}

export interface MarkInstance {
  placement: string;
  /** Centre of the detail on the surface, mm, world. */
  position: Vec3;
  /** Outward unit normal of the surface there. */
  normal: Vec3;
  /** Size in mm: across (`dot`), long (`line`) or wide (`smile`, `oval`). */
  size: number;
  /** Shape (the placement's, `dot` without one). */
  shape: EmbroideryShape;
  /** Palette colour id of the thread, when the placement names one. */
  color?: string;
  /**
   * Unit tangent along the round towards larger angles ("right" as seen from the front), and
   * `up = normal × right`, towards the next rows: the frame a shape is drawn in.
   */
  right: Vec3;
  up: Vec3;
  /** `line` and `smile`: the thread's centre line, points on the surface, mm, world. */
  path?: Vec3[];
}

export type AssemblyFindingCode =
  | "UNKNOWN_TARGET"
  | "UNKNOWN_PART"
  | "MISSING_PART"
  | "UNKNOWN_ROW"
  | "SELF_ATTACH"
  | "CYCLE"
  | "NO_MODEL"
  | "EXTRA_PLACEMENT"
  /** A part ×2 with one placement at 0°/180° (or on the target's end): both copies coincide. */
  | "MIRROR_OVERLAP"
  /** An attach placement of a part that is crocheted onto another part: the join wins. */
  | "JOINED";

export interface AssemblyFinding {
  code: AssemblyFindingCode;
  placementId: string;
  /** The part concerned (index into `doc.parts`), where there is one. */
  part?: number;
  message: string;
}

export interface AssemblyScene {
  instances: PartInstance[];
  eyes: EyeInstance[];
  marks: MarkInstance[];
  findings: AssemblyFinding[];
}

export interface ComposeOptions {
  /** Eye diameter when a placement has no `size` (mm). Default 10. */
  defaultEyeMm?: number;
  /** Embroidery size when a placement has no `size` (mm). Default 5. */
  defaultMarkMm?: number;
  /** Gap between the main group and parts set beside it (mm). Default 15. */
  gapMm?: number;
  /**
   * Turn the whole scene about the vertical axis so that it faces +Z (the default view
   * direction): where the eyes look when the main group has eyes, else the front (angle 0)
   * of the main part's widest round. Default false: the main part keeps its own pose.
   */
  faceFront?: boolean;
  /**
   * Parts crocheted together (`buildJoinedModels(doc).components`): their copies are drawn as
   * the joint relaxation put them, as one group around the component's largest copy, and
   * placements, eyes and embroidery on them use their joined models. Attach placements of a
   * joined part are dropped (finding `JOINED`): the join decides.
   */
  joined?: ReadonlyArray<Pick<JoinedComponent, "root"> & { parts: ReadonlyArray<Pick<JoinedPart, "part" | "copy" | "graph" | "finish">> }>;
}

export const DEFAULT_EYE_MM = 10;
export const DEFAULT_MARK_MM = 5;

// ---------------------------------------------------------------------------
// Small vector / matrix helpers
// ---------------------------------------------------------------------------

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
function normalize(a: Vec3): Vec3 {
  const l = length(a);
  return l > 1e-12 ? scale(a, 1 / l) : [0, 0, 0];
}
/** `a` without its component along unit `n`. */
const reject = (a: Vec3, n: Vec3): Vec3 => sub(a, scale(n, dot(a, n)));

/** `m · v`. */
export function rotate(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** A point from a part's pose into the world. */
export function applyTransform(t: RigidTransform, p: Vec3): Vec3 {
  return add(rotate(t.rotation, p), t.translation);
}

/** `a ∘ b`: first `b`, then `a`. */
export function composeTransforms(a: RigidTransform, b: RigidTransform): RigidTransform {
  const r = a.rotation;
  const s = b.rotation;
  const m = [0, 0, 0, 0, 0, 0, 0, 0, 0] as Mat3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      m[3 * i + j] = r[3 * i]! * s[j]! + r[3 * i + 1]! * s[3 + j]! + r[3 * i + 2]! * s[6 + j]!;
    }
  }
  return { rotation: m, translation: applyTransform(a, b.translation) };
}

/** The transform as a column-major 4×4 matrix (`THREE.Matrix4.fromArray`). */
export function transformMatrix4(t: RigidTransform): number[] {
  const r = t.rotation;
  const [x, y, z] = t.translation;
  return [r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, x, y, z, 1];
}

/** Rotation whose columns are `c0, c1, c2`. */
function fromColumns(c0: Vec3, c1: Vec3, c2: Vec3): Mat3 {
  return [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]];
}

/** `a · bᵀ` for rotations given by their columns: maps frame `b` onto frame `a`. */
function frameToFrame(a: [Vec3, Vec3, Vec3], b: [Vec3, Vec3, Vec3]): Mat3 {
  const A = fromColumns(...a);
  const m = [0, 0, 0, 0, 0, 0, 0, 0, 0] as Mat3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      // (A · Bᵀ)[i][j] = Σ_k A[i][k] · B[j][k]; B's column k is b[k].
      m[3 * i + j] = A[3 * i]! * b[0][j]! + A[3 * i + 1]! * b[1][j]! + A[3 * i + 2]! * b[2][j]!;
    }
  }
  return m;
}

// ---------------------------------------------------------------------------
// Part geometry
// ---------------------------------------------------------------------------

function fabricIds(graph: StitchGraph, row: GraphRow): number[] {
  const ids: number[] = [];
  for (let id = row.firstNode; id < row.firstNode + row.nodeCount; id++) {
    if (isFabricNode(graph.nodes[id]!)) ids.push(id);
  }
  return ids;
}

function P(graph: StitchGraph, id: number): Vec3 {
  const p = graph.positions;
  return [p[3 * id]!, p[3 * id + 1]!, p[3 * id + 2]!];
}

function centroid(graph: StitchGraph, ids: readonly number[]): Vec3 {
  let c: Vec3 = [0, 0, 0];
  for (const id of ids) c = add(c, P(graph, id));
  return ids.length > 0 ? scale(c, 1 / ids.length) : c;
}

/** Rows with fabric stitches, in working order. */
function fabricRows(graph: StitchGraph): Array<{ row: GraphRow; ids: number[] }> {
  return graph.rows.map((row) => ({ row, ids: fabricIds(graph, row) })).filter((r) => r.ids.length > 0);
}

/** Horizontal unit direction from a round's centre to its first stitch (the back). */
function startDirection(graph: StitchGraph, ids: readonly number[]): Vec3 {
  const c = centroid(graph, ids);
  const s = P(graph, ids[0]!);
  const d: Vec3 = [s[0] - c[0], 0, s[2] - c[2]];
  const l = length(d);
  return l > 1e-9 ? scale(d, 1 / l) : [0, 0, -1];
}

const isRound = (r: { row: GraphRow; ids: number[] }) => r.row.closed && r.ids.length >= 3;

/**
 * A round with fewer stitches than this is a poor guide to where the front is (a magic ring,
 * the last rounds before gathering): its first stitch sits up to half a stitch — tens of
 * degrees — off the line the other rounds' starts keep. Such a round borrows the front of
 * the nearest round that has enough stitches, where the part has one.
 */
const FRONT_MIN_STITCHES = 12;

/**
 * The front of a part in its pose at row `rowId` (angle 0: opposite the start of the round),
 * horizontal; for a part without rounds the fabric's front (+Z). A row that is not a round,
 * or a round of fewer than `FRONT_MIN_STITCHES`, borrows the front of the nearest round that
 * has them.
 */
function frontAt(graph: StitchGraph, rowId: string | undefined): Vec3 {
  const rows = fabricRows(graph);
  const all = rows.filter(isRound);
  if (all.length === 0) return [0, 0, 1];
  const wide = all.filter((r) => r.ids.length >= FRONT_MIN_STITCHES);
  const rounds = wide.length > 0 ? wide : all;
  const at = rows.findIndex((r) => r.row.rowId === rowId);
  let best = rounds[0]!;
  if (at >= 0) {
    let bestD = Infinity;
    for (const r of rounds) {
      const d = Math.abs(rows.indexOf(r) - at);
      if (d < bestD) {
        bestD = d;
        best = r;
      }
    }
  }
  return scale(startDirection(graph, best.ids), -1);
}

interface AttachEnd {
  /** Centre of the last row. */
  center: Vec3;
  /** Mean distance of the last row's stitches from it. */
  radius: number;
  /**
   * `"round"`: open or gathered round, `front` is its angle-0 direction.
   * `"seam"`: flat seam (flat finish, or a piece in rows), `seam` along it and `face` across.
   */
  kind: "round" | "seam";
  front: Vec3;
  seam: Vec3;
  face: Vec3;
}

/** How a part is sewn on: its last row (see the module doc). `null` without stitches. */
function attachEnd(model: AssemblyPartModel): AttachEnd | null {
  const { graph } = model;
  const rows = fabricRows(graph);
  const last = rows[rows.length - 1];
  if (!last) return null;
  const center = centroid(graph, last.ids);
  const radius = last.ids.reduce((s, id) => s + length(sub(P(graph, id), center)), 0) / last.ids.length;
  const up: Vec3 = [0, 1, 0];
  if (!isRound(last)) {
    // A piece in rows: its last row runs along X, the fabric faces +Z.
    return { center, radius, kind: "seam", front: [0, 0, 1], seam: [1, 0, 0], face: [0, 0, 1] };
  }
  // A small last round (a closing round) takes its front from the nearest wider round.
  const front = last.ids.length >= FRONT_MIN_STITCHES ? scale(startDirection(graph, last.ids), -1) : frontAt(graph, last.row.rowId);
  const start = scale(front, -1);
  if (model.finish === "flat") {
    // Folds at the round's start and opposite it: the seam runs through both.
    return { center, radius, kind: "seam", front, seam: start, face: normalize(cross(up, start)) };
  }
  return { center, radius, kind: "round", front, seam: normalize(cross(front, up)), face: front };
}

/**
 * Where a part pulled over a target (`cover`) sits in the target's pose: turned about the
 * shared axis only (both grow along +Y from their start, so the cover's first round lies over
 * the target's start), its last round centred between row `rowId` of the target and the next,
 * its front (angle 0 of its last round) towards the target's angle `angleDeg` at that row.
 * `null` when the row has no stitches or the cover none.
 */
function coverTransform(target: AssemblyPartModel, cover: AssemblyPartModel, rowId: string, angleDeg: number): RigidTransform | null {
  const rows = fabricRows(target.graph);
  const index = rows.findIndex((r) => r.row.rowId === rowId);
  const end = attachEnd(cover);
  if (index < 0 || !end) return null;
  const here = centroid(target.graph, rows[index]!.ids);
  const next = rows[index + 1];
  const rim = next ? scale(add(here, centroid(target.graph, next.ids)), 0.5) : here;
  const a = placementAnchor(target.graph, rowId, angleDeg);
  let face: Vec3 = a ? [a.point[0] - here[0], 0, a.point[2] - here[2]] : [0, 0, 0];
  if (length(face) < 1e-9) face = frontAt(target.graph, rowId);
  face = normalize(face);
  const up: Vec3 = [0, 1, 0];
  const front = normalize([end.front[0], 0, end.front[2]]);
  const rotation = frameToFrame([face, up, cross(face, up)], [front, up, cross(front, up)]);
  return { rotation, translation: sub(rim, rotate(rotation, end.center)) };
}

/** Where a placement sits on its target, in the target's pose. */
interface LocalAnchor {
  point: Vec3;
  normal: Vec3;
  /** Distance of the point from the target's axis (curvature for the sinking). */
  radius: number;
  /** Centred on the target's end (last row). */
  end: boolean;
}

function localAnchor(model: AssemblyPartModel, rowId: string, angleDeg: number, endMode: boolean): LocalAnchor | null {
  const { graph } = model;
  const rows = fabricRows(graph);
  const index = rows.findIndex((r) => r.row.rowId === rowId);
  if (index < 0) return null;
  const last = rows[rows.length - 1]!;
  if (endMode && index === rows.length - 1 && isRound(last) && rows.length > 1) {
    return { point: centroid(graph, last.ids), normal: [0, 1, 0], radius: 0, end: true };
  }
  const a = placementAnchor(graph, rowId, angleDeg);
  if (!a) return null;
  const axis = isRound(rows[index]!) ? centroid(graph, rows[index]!.ids) : null;
  let radius = Infinity;
  if (axis) {
    // The round bends the surface across the axis by cos/R (Meusnier): R over the normal's
    // radial part. Near a pole or on a flat bottom the normal is almost axial, the surface
    // there is nearly flat and nothing needs sinking.
    const radial: Vec3 = [a.point[0] - axis[0], 0, a.point[2] - axis[2]];
    const R = length(radial);
    const cos = R > 1e-9 ? Math.abs(dot(a.normal, scale(radial, 1 / R))) : 0;
    radius = R / Math.max(cos, MIN_RADIAL_COS);
  }
  return { point: a.point, normal: a.normal, radius, end: false };
}

/** Stitches around row `rowId` (its width; at least 1). */
function rowStitches(graph: StitchGraph, rowId: string): number {
  const row = graph.rows.find((r) => r.rowId === rowId);
  if (!row) return 1;
  return Math.max(1, fabricIds(graph, row).length);
}

/** Below this |cos| between normal and radial direction the surface counts as flat. */
const MIN_RADIAL_COS = 0.05;

/**
 * How far the target's real surface falls away below the tangent plane at `a` (normal `n`)
 * under the rim of an end of radius `r`: the mean depth of the target's stitches whose foot
 * on the plane lies on the rim (0.6 r … r from `a`), counting only the near side of the part.
 */
function rimGap(graph: StitchGraph, a: Vec3, n: Vec3, r: number): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < graph.nodes.length; i++) {
    if (!isFabricNode(graph.nodes[i]!)) continue;
    const d = sub(P(graph, i), a);
    const along = dot(d, n);
    if (along > 0 || along < -r) continue;
    const across = length(reject(d, n));
    if (across < 0.6 * r || across > r) continue;
    sum += -along;
    count++;
  }
  return count > 0 ? sum / count : 0;
}

/** Sagitta of a chord of half-width `r` on a circle of radius `R` (0 when flat). */
function sagitta(R: number, r: number): number {
  if (!Number.isFinite(R) || R <= 0) return 0;
  const h = Math.min(r, R);
  return R - Math.sqrt(Math.max(0, R * R - h * h));
}

/**
 * Rotation and translation that sew `end` onto the target at world point `p` with outward
 * normal `n`; `front` and `up` are the target's front and axis in the world.
 */
function attachTransform(end: AttachEnd, p: Vec3, n: Vec3, front: Vec3, up: Vec3, sink: number, patch = false): RigidTransform {
  const yLocal: Vec3 = [0, 1, 0];
  const yWorld = scale(n, -1); // growth axis into the target
  let rotation: Mat3;
  if (end.kind === "round") {
    // The part's front towards the target's front, projected across the axis. A patch lies
    // on the surface: its front (angle 0) points up along the target's axis, like 12 o'clock.
    let want = patch ? reject(up, n) : reject(front, n);
    if (length(want) < 0.3) want = patch ? reject(front, n) : reject(up, n);
    if (length(want) < 1e-6) want = reject([0, 0, 1], n);
    want = normalize(want);
    rotation = frameToFrame([want, yWorld, cross(want, yWorld)], [end.front, yLocal, cross(end.front, yLocal)]);
  } else {
    // The seam along the target's round (tangent), the face towards the target's front.
    let seam = cross(up, n);
    if (length(seam) < 0.3) seam = cross(n, front); // at a pole: seam across the front
    if (length(seam) < 1e-6) seam = cross(n, [0, 0, 1]);
    seam = normalize(seam);
    const r = frameToFrame([seam, yWorld, cross(seam, yWorld)], [end.seam, yLocal, cross(end.seam, yLocal)]);
    const face = rotate(r, end.face);
    if (dot(face, front) >= -1e-9) rotation = r;
    else {
      const flipped = scale(seam, -1);
      rotation = frameToFrame([flipped, yWorld, cross(flipped, yWorld)], [end.seam, yLocal, cross(end.seam, yLocal)]);
    }
  }
  const base = sub(p, scale(n, sink));
  return { rotation, translation: sub(base, rotate(rotation, end.center)) };
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

const instanceKey = (part: number, copy: number) => `${part}:${copy}`;

interface Assignment {
  placement: Placement;
  mirrored: boolean;
  target: number;
}

/**
 * A mark's frame is turned upright when its "up" points down by more than this (the y part of
 * the unit vector): sideways frames (a mark on the flank of a part lying down) stay as they are.
 */
const UPRIGHT_TOLERANCE = 0.2;

/** Half the angle (degrees) over which a mark's frame is measured. */
const MARK_PROBE_DEG = 3;
/** Points along a `line` or `smile` thread. */
const THREAD_POINTS = 13;
/** How far the middle of a smile hangs below its ends, as a share of its width. */
const SMILE_DEPTH = 0.28;

/** A "right" for a mark where the round gives none (a pole): horizontal, across the normal. */
function fallbackRight(n: Vec3): Vec3 {
  const r = normalize(cross([0, 1, 0], n));
  return length(r) > 0.5 ? r : [1, 0, 0];
}

/**
 * Centre line of a `line` or `smile` thread of width `size` mm centred on `a`: across the
 * round it follows the surface (each point is the anchor at its own angle, `mmPerDeg` from the
 * frame's chord), a smile then hangs its middle `SMILE_DEPTH · size` below its ends, moved
 * along `up`, half above and half below the anchor. Without a usable round (a pole) the
 * points lie in the tangent plane.
 */
function threadPath(
  shape: "line" | "smile",
  size: number,
  a: { position: Vec3; normal: Vec3 },
  right: Vec3,
  up: Vec3,
  mmPerDeg: number,
  at: (angle: number) => { position: Vec3; normal: Vec3 } | null,
  angle: number,
): Vec3[] {
  const out: Vec3[] = [];
  const depth = shape === "smile" ? SMILE_DEPTH * size : 0;
  for (let i = 0; i < THREAD_POINTS; i++) {
    const s = (2 * i) / (THREAD_POINTS - 1) - 1;
    const x = (s * size) / 2;
    const y = depth * (s * s - 0.5);
    const onRound = mmPerDeg > 1e-6 ? at(angle + x / mmPerDeg) : null;
    const base = onRound ? onRound.position : add(a.position, scale(right, x));
    out.push(add(base, scale(up, y)));
  }
  return out;
}

/**
 * A ring (finish `join`: a doughnut, a wreath) that nothing holds stands up, its hole facing
 * the viewer: its axis (+Y in its pose) turns to +Z and its front (angle 0 of its widest
 * round) up, so angles on it read like a clock face. Null for any other part.
 */
function ringPose(model: AssemblyPartModel): RigidTransform | null {
  if (model.finish !== "join") return null;
  let widest: string | undefined;
  let most = -1;
  for (const r of fabricRows(model.graph)) {
    if (isRound(r) && r.ids.length > most) {
      most = r.ids.length;
      widest = r.row.rowId;
    }
  }
  const f = frontAt(model.graph, widest);
  const rotation = frameToFrame([[0, 1, 0], [0, 0, 1], [1, 0, 0]], [f, [0, 1, 0], cross(f, [0, 1, 0])]);
  return { rotation, translation: [0, 0, 0] };
}

/** A patch is at most this deep (along its axis) for its width (see `isPatch`). */
const PATCH_ASPECT = 0.3;
/** Gap between a laid-on patch's stitches and the surface under it, in its stitch widths. */
const PATCH_CLEARANCE = 0.55;
/** Smoothing passes over a patch's offsets (neighbouring stitches move together). */
const PATCH_SMOOTHING = 4;
/** How far past the first target stitch under a patch stitch its near side reaches, in stitch widths. */
const NEAR_SIDE = 4.5;

/**
 * Whether a part is a patch that is laid onto the surface it is sewn to: finished open, at
 * least two rows, and much flatter along its axis (the sewing direction) than it is wide - a
 * disc, a yolk, a face patch. Tubes, cups and closed pieces stand as they are.
 */
export function isPatch(model: AssemblyPartModel): boolean {
  if (model.finish !== "open" || fabricRows(model.graph).length < 2) return false;
  const g = model.graph;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.nodes.length; i++) {
    const p = P(g, i);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, p[k]!);
      max[k] = Math.max(max[k]!, p[k]!);
    }
  }
  const width = Math.max(max[0] - min[0], max[2] - min[2]);
  return width > 0 && max[1] - min[1] < PATCH_ASPECT * width;
}

/**
 * Offsets (world, per node of `patch`) that lay the patch onto the target's surface: each
 * stitch moves along the sewing axis `axis` (unit, into the target) until it sits
 * `clearance` mm above the surface measured under it - a Gaussian-weighted mean of the target
 * stitches around that line on the near side. Stitches with nothing under them (hanging over
 * an edge) take the mean offset; the offsets are then smoothed along the patch's own edges.
 */
function drapeOffsets(
  patch: StitchGraph,
  T: RigidTransform,
  target: StitchGraph,
  TT: RigidTransform,
  axis: Vec3,
  clearance: number,
): Float32Array {
  const n = patch.nodes.length;
  const pts = Array.from({ length: n }, (_, i) => applyTransform(T, P(patch, i)));
  let c: Vec3 = [0, 0, 0];
  for (const p of pts) c = add(c, p);
  c = scale(c, 1 / Math.max(1, n));
  let reach = 0;
  for (const p of pts) reach = Math.max(reach, length(sub(p, c)));
  const sigma = target.gauge.stitchWidthMm;
  const near: Vec3[] = [];
  for (let j = 0; j < target.nodes.length; j++) {
    if (!isFabricNode(target.nodes[j]!)) continue;
    const q = applyTransform(TT, P(target, j));
    if (length(sub(q, c)) < reach + 3 * sigma) near.push(q);
  }
  const depth = new Float64Array(n);
  const known = new Uint8Array(n);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    const hits: { t: number; w: number }[] = [];
    let first = Infinity;
    for (const q of near) {
      const d = sub(q, p);
      const t = dot(d, axis);
      if (Math.abs(t) > reach + 2 * sigma) continue;
      const lateral = length(sub(d, scale(axis, t)));
      if (lateral > 2.5 * sigma) continue;
      hits.push({ t, w: Math.exp(-((lateral / sigma) ** 2)) });
      first = Math.min(first, t);
    }
    // Only the near side: the far wall of the target lies a body's depth further in, and a
    // patch about as wide as the target (a beard on a head) reaches it too.
    let wsum = 0;
    let tsum = 0;
    for (const { t, w } of hits) {
      if (t > first + NEAR_SIDE * sigma) continue;
      wsum += w;
      tsum += w * t;
    }
    if (wsum > 1e-3) {
      depth[i] = tsum / wsum - clearance;
      known[i] = 1;
      sum += depth[i]!;
      count++;
    }
  }
  const mean = count > 0 ? sum / count : 0;
  for (let i = 0; i < n; i++) if (!known[i]) depth[i] = mean;
  // Smooth along the patch's own links, so neighbouring stitches move together.
  for (let pass = 0; pass < PATCH_SMOOTHING; pass++) {
    const acc = Float64Array.from(depth);
    const deg = new Float64Array(n).fill(1);
    for (const e of patch.edges) {
      acc[e.a] = acc[e.a]! + depth[e.b]!;
      acc[e.b] = acc[e.b]! + depth[e.a]!;
      deg[e.a] = deg[e.a]! + 1;
      deg[e.b] = deg[e.b]! + 1;
    }
    for (let i = 0; i < n; i++) depth[i] = acc[i]! / deg[i]!;
  }
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[3 * i] = axis[0] * depth[i]!;
    out[3 * i + 1] = axis[1] * depth[i]!;
    out[3 * i + 2] = axis[2] * depth[i]!;
  }
  return out;
}

/** Gap between a pulled-over part and the target under it, in the cover's stitch widths. */
const COVER_CLEARANCE = 0.5;

/**
 * Offsets (world, per node of `cover`) that keep a part pulled over a target outside it, as
 * the fabric of a helmet stretches over a head that is a little too big for it: every stitch
 * of the cover that lies inside the target (seen from the centre of the target's covered rows,
 * `rowId` and before) moves outwards along that line until it is `clearance` mm outside the
 * target's surface there — a Gaussian-weighted mean of the target stitches around the line.
 * The offsets are smoothed along the cover's own links; stitches outside stay where they are.
 */
function fitOffsets(
  cover: StitchGraph,
  T: RigidTransform,
  target: StitchGraph,
  TT: RigidTransform,
  rowId: string,
  clearance: number,
): Float32Array {
  const n = cover.nodes.length;
  const rows = fabricRows(target);
  const until = rows.findIndex((r) => r.row.rowId === rowId);
  const covered = rows.slice(0, until < 0 ? rows.length : until + 2).flatMap((r) => r.ids);
  const surface = rows.flatMap((r) => r.ids).map((id) => applyTransform(TT, P(target, id)));
  let c: Vec3 = [0, 0, 0];
  for (const id of covered) c = add(c, applyTransform(TT, P(target, id)));
  c = scale(c, 1 / Math.max(1, covered.length));
  const sigma = target.gauge.stitchWidthMm;
  const push = new Float64Array(n);
  const dirs: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const p = applyTransform(T, P(cover, i));
    const r = length(sub(p, c));
    const u = r > 1e-9 ? scale(sub(p, c), 1 / r) : ([0, 1, 0] as Vec3);
    dirs.push(u);
    let wsum = 0;
    let rsum = 0;
    for (const q of surface) {
      const d = sub(q, c);
      const t = dot(d, u);
      if (t <= 0) continue;
      const lateral = length(sub(d, scale(u, t)));
      if (lateral > 2.5 * sigma) continue;
      const w = Math.exp(-((lateral / sigma) ** 2));
      wsum += w;
      rsum += w * t;
    }
    if (wsum > 1e-3) push[i] = Math.max(0, rsum / wsum + clearance - r);
  }
  // Smooth along the cover's own links, so neighbouring stitches move together; a stitch
  // never moves less than its neighbours' mean suggests nor inwards.
  for (let pass = 0; pass < PATCH_SMOOTHING; pass++) {
    const acc = Float64Array.from(push);
    const deg = new Float64Array(n).fill(1);
    for (const e of cover.edges) {
      acc[e.a] = acc[e.a]! + push[e.b]!;
      acc[e.b] = acc[e.b]! + push[e.a]!;
      deg[e.a] = deg[e.a]! + 1;
      deg[e.b] = deg[e.b]! + 1;
    }
    for (let i = 0; i < n; i++) push[i] = Math.max(push[i]!, acc[i]! / deg[i]!);
  }
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    const u = dirs[i]!;
    out[3 * i] = u[0] * push[i]!;
    out[3 * i + 1] = u[1] * push[i]!;
    out[3 * i + 2] = u[2] * push[i]!;
  }
  return out;
}

/** The drape offset of the node of `graph` nearest to the local point `p` (zero without drape). */
function drapeAt(graph: StitchGraph, drape: Float32Array | undefined, p: Vec3): Vec3 {
  if (!drape) return [0, 0, 0];
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < graph.nodes.length; i++) {
    const d = length(sub(P(graph, i), p));
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best < 0 ? [0, 0, 0] : [drape[3 * best]!, drape[3 * best + 1]!, drape[3 * best + 2]!];
}

/**
 * The assembled scene of `doc`: `models[i]` is the relaxed model of `doc.parts[i]` (null or
 * missing when it could not be built). See the module doc for the rules.
 */
export function composeAssembly(
  doc: AssemblyDocument,
  models: ReadonlyArray<AssemblyPartModel | null | undefined>,
  opts: ComposeOptions = {},
): AssemblyScene {
  const defaultEye = opts.defaultEyeMm ?? DEFAULT_EYE_MM;
  const defaultMark = opts.defaultMarkMm ?? DEFAULT_MARK_MM;
  const gap = opts.gapMm ?? 15;
  const findings: AssemblyFinding[] = [];
  const placements = doc.assembly ?? [];

  const byId = new Map<string, number>();
  doc.parts.forEach((p, i) => {
    if (p.id !== undefined && !byId.has(p.id)) byId.set(p.id, i);
  });

  // Parts crocheted together: their copies in the common frame of their component. The root
  // of a component is placed like any part (sewn on, or a group of its own); the other copies
  // move with it.
  const joinedModel = new Map<string, AssemblyPartModel>();
  const joinedRoot = new Map<string, string>();
  /** Joined copies that are not their component's root, per part. */
  const followers = new Map<number, number[]>();
  const nonRoot = new Set<string>();
  for (const c of opts.joined ?? []) {
    const rootPart = c.parts[c.root];
    if (!rootPart) continue;
    const rootKey = instanceKey(rootPart.part, rootPart.copy);
    for (const p of c.parts) {
      if (p.part < 0 || p.part >= doc.parts.length || p.graph.nodes.length === 0) continue;
      const key = instanceKey(p.part, p.copy);
      joinedModel.set(key, { graph: p.graph, finish: p.finish });
      joinedRoot.set(key, rootKey);
      if (key === rootKey) continue;
      nonRoot.add(key);
      const list = followers.get(p.part) ?? [];
      list.push(p.copy);
      followers.set(p.part, list);
    }
  }
  /** The model of a part copy: its joined model, else the part's own. */
  const modelOf = (part: number, copy: number): AssemblyPartModel | null | undefined =>
    joinedModel.get(instanceKey(part, copy)) ?? models[part];
  const usableModel = (m: AssemblyPartModel | null | undefined) => !!m && m.graph.nodes.length > 0 && fabricRows(m.graph).length > 0;
  const quantity = (i: number) => Math.max(1, Math.floor(doc.parts[i]?.quantity ?? 1));
  const usable = (i: number) => Array.from({ length: quantity(i) }, (_, c) => c).some((c) => usableModel(modelOf(i, c)));
  /** Copies of part `i` that take its placements, in copy order (all but joined followers). */
  const placeable = (i: number) => placeableCopies(quantity(i), i, nonRoot);

  // 1. Resolve references; collect attach placements per attached part.
  const attaches = new Map<number, Placement[]>();
  const decorations: Array<{ placement: Placement; target: number }> = [];
  for (const pl of placements) {
    const target = byId.get(pl.target);
    if (target === undefined) {
      findings.push({ code: "UNKNOWN_TARGET", placementId: pl.id, message: `Placement "${pl.id}": target part "${pl.target}" does not exist.` });
      continue;
    }
    if (!usable(target)) {
      findings.push({ code: "NO_MODEL", placementId: pl.id, part: target, message: `Placement "${pl.id}": target part "${pl.target}" has no model.` });
      continue;
    }
    const targetGraph = modelOf(target, 0)!.graph;
    if (!targetGraph.rows.some((r) => r.rowId === pl.row) || !placementAnchor(targetGraph, pl.row, 0)) {
      findings.push({ code: "UNKNOWN_ROW", placementId: pl.id, part: target, message: `Placement "${pl.id}": part "${pl.target}" has no stitches in row "${pl.row}".` });
      continue;
    }
    if (!placesPart(pl.kind)) {
      decorations.push({ placement: pl, target });
      continue;
    }
    if (pl.part === undefined) {
      findings.push({ code: "MISSING_PART", placementId: pl.id, message: `Placement "${pl.id}" attaches something, but does not say which part.` });
      continue;
    }
    const part = byId.get(pl.part);
    if (part === undefined) {
      findings.push({ code: "UNKNOWN_PART", placementId: pl.id, message: `Placement "${pl.id}": part "${pl.part}" does not exist.` });
      continue;
    }
    if (part === target) {
      findings.push({ code: "SELF_ATTACH", placementId: pl.id, part, message: `Placement "${pl.id}" attaches part "${pl.part}" to itself.` });
      continue;
    }
    if (!usable(part)) {
      findings.push({ code: "NO_MODEL", placementId: pl.id, part, message: `Placement "${pl.id}": part "${pl.part}" has no model.` });
      continue;
    }
    const list = attaches.get(part) ?? [];
    if (followers.has(part) && list.length >= placeable(part).length) {
      // Every copy that could take it is crocheted onto another part.
      findings.push({
        code: "JOINED",
        placementId: pl.id,
        part,
        message: `Placement "${pl.id}": part "${pl.part}" is crocheted onto another part; the join decides where it sits.`,
      });
      continue;
    }
    list.push(pl);
    attaches.set(part, list);
  }

  /** Mirroring (angle → −angle) does not move it: 0°, 180°, or centred on the target's end. */
  const mirrorOverlaps = (pl: Placement) => {
    if (Math.abs(pl.angle) % 180 === 0) return true;
    const t = byId.get(pl.target);
    const anchor = t === undefined ? null : localAnchor(modelOf(t, 0)!, pl.row, pl.angle, true);
    return anchor?.end ?? false;
  };

  // 2. Instances: the k-th placeable copy of a part takes its k-th placement; one placement
  // and two or more placeable copies mirrors the second. The first placeable copy is always
  // drawn (placed or beside). Joined followers are drawn with their component's root.
  const drawn: Array<{ part: number; copy: number; assignment?: Assignment }> = [];
  doc.parts.forEach((_, part) => {
    if (!usable(part)) return;
    for (const copy of [...(followers.get(part) ?? [])].sort((a, b) => a - b)) drawn.push({ part, copy });
    const free = placeable(part).filter((c) => usableModel(modelOf(part, c)));
    if (free.length === 0) return;
    const list = attaches.get(part) ?? [];
    const q = free.length;
    for (const extra of list.slice(q)) {
      findings.push({ code: "EXTRA_PLACEMENT", placementId: extra.id, part, message: `Placement "${extra.id}": part has only ${q} ${q === 1 ? "copy" : "copies"}.` });
    }
    const count = list.length === 0 ? 1 : list.length === 1 ? Math.min(q, 2) : Math.min(q, list.length);
    if (list.length === 1 && q >= 2 && mirrorOverlaps(list[0]!)) {
      findings.push({
        code: "MIRROR_OVERLAP",
        placementId: list[0]!.id,
        part,
        message: `Placement "${list[0]!.id}": the mirrored second copy lands on the first (angle 0 or 180, or centred on the target's end).`,
      });
    }
    for (let k = 0; k < count; k++) {
      const copy = free[k]!;
      const placement = list.length === 1 ? list[0] : list[k];
      const target = placement ? byId.get(placement.target)! : -1;
      drawn.push(
        placement
          ? { part, copy, assignment: { placement, mirrored: list.length === 1 && k === 1, target } }
          : { part, copy },
      );
    }
  });
  const drawnKeys = new Set(drawn.map((d) => instanceKey(d.part, d.copy)));
  const targetCopy = (target: number, copy: number) => (drawnKeys.has(instanceKey(target, copy)) ? copy : 0);

  // 3. Transforms relative to each group's root, resolved recursively (cycles detected).
  const local = new Map<string, { transform: RigidTransform; root: string } | null>();
  const visiting: string[] = [];
  const cyclic = new Set<string>();
  const byKey = new Map(drawn.map((d) => [instanceKey(d.part, d.copy), d]));

  const resolve = (key: string): { transform: RigidTransform; root: string } | null => {
    if (local.has(key)) return local.get(key)!;
    const inst = byKey.get(key)!;
    const joinedTo = joinedRoot.get(key);
    if (joinedTo !== undefined && joinedTo !== key && byKey.has(joinedTo)) {
      // In the common frame of its component: it moves with the component's root (which may
      // itself be sewn on).
      const onStack = visiting.indexOf(key);
      if (onStack >= 0) {
        for (const k of visiting.slice(onStack)) cyclic.add(k);
        return null;
      }
      visiting.push(key);
      const rootAt = resolve(joinedTo);
      visiting.pop();
      const out = rootAt && !cyclic.has(key) ? { transform: rootAt.transform, root: rootAt.root } : null;
      local.set(key, out);
      return out;
    }
    if (!inst.assignment) {
      const m = modelOf(inst.part, inst.copy);
      const out = { transform: (m && ringPose(m)) ?? IDENTITY_TRANSFORM, root: key };
      local.set(key, out);
      return out;
    }
    const onStack = visiting.indexOf(key);
    if (onStack >= 0) {
      for (const k of visiting.slice(onStack)) cyclic.add(k);
      return null;
    }
    visiting.push(key);
    const { placement, mirrored, target } = inst.assignment;
    const tKey = instanceKey(target, targetCopy(target, inst.copy));
    const parent = resolve(tKey);
    visiting.pop();
    if (!parent || cyclic.has(key)) {
      local.set(key, null);
      return null;
    }
    const targetModel = modelOf(target, targetCopy(target, inst.copy))!;
    const angle = mirrored ? -placement.angle : placement.angle;
    if (placement.kind === "cover") {
      const over = coverTransform(targetModel, modelOf(inst.part, inst.copy)!, placement.row, angle);
      const out = over ? { transform: composeTransforms(parent.transform, over), root: parent.root } : null;
      local.set(key, out);
      return out;
    }
    const anchor = localAnchor(targetModel, placement.row, angle, true)!;
    const end = attachEnd(modelOf(inst.part, inst.copy)!)!;
    const T = parent.transform;
    const p = applyTransform(T, anchor.point);
    const n = normalize(rotate(T.rotation, anchor.normal));
    const front = normalize(rotate(T.rotation, frontAt(targetModel.graph, placement.row)));
    // "Up" along the target's axis, turned to the real up where the target hangs upside down
    // (a head worked from the top down, sewn on with its last round): the clock on a patch
    // and the roll of a part at the target's front read the same as on an upright target.
    const axis = rotate(T.rotation, [0, 1, 0]);
    const up = axis[1] < -UPRIGHT_TOLERANCE ? scale(axis, -1) : axis;
    // Sink the end so its rim meets the surface: the curvature across the round (sagitta)
    // and the measured gap under the rim, whichever is smaller (flat bottoms, poles) — and
    // never more than a yarn diameter (a seam sits on the fabric, not inside the piece).
    const sink = anchor.end
      ? 0
      : Math.min(
          sagitta(anchor.radius, end.radius),
          rimGap(targetModel.graph, anchor.point, anchor.normal, end.radius),
          targetModel.graph.gauge.yarnDiameterMm,
        );
    const patch = isPatch(modelOf(inst.part, inst.copy)!);
    const out = { transform: attachTransform(end, p, n, front, up, sink, patch), root: parent.root };
    local.set(key, out);
    return out;
  };

  for (const d of drawn) resolve(instanceKey(d.part, d.copy));
  const reported = new Set<string>();
  for (const key of cyclic) {
    const inst = byKey.get(key)!;
    if (!inst.assignment) continue; // a joined follower: its root's placement is reported
    const id = inst.assignment.placement.id;
    if (reported.has(id)) continue;
    reported.add(id);
    findings.push({ code: "CYCLE", placementId: id, part: inst.part, message: `Placement "${id}" is part of a cycle: the parts are attached to each other.` });
  }

  // 4. Groups: a root with everything attached to it; unresolved instances stand alone.
  const groupOf = new Map<string, string>();
  for (const d of drawn) {
    const key = instanceKey(d.part, d.copy);
    groupOf.set(key, local.get(key)?.root ?? key);
  }
  const groups = [...new Set(drawn.map((d) => groupOf.get(instanceKey(d.part, d.copy))!))];
  const members = (g: string) => drawn.filter((d) => groupOf.get(instanceKey(d.part, d.copy)) === g);
  const targeted = new Set<number>([...decorations.map((d) => d.target)]);
  for (const d of drawn) if (d.assignment && local.get(instanceKey(d.part, d.copy))) targeted.add(d.assignment.target);
  const rootPart = (g: string) => byKey.get(g)!.part;
  const rootModel = (g: string) => modelOf(rootPart(g), byKey.get(g)!.copy)!;
  const stitches = (g: string) => rootModel(g).graph.nodes.length;
  const isRealRoot = (g: string) => local.get(g) !== null && !byKey.get(g)!.assignment;
  const ranked = [...groups].sort((a, b) => {
    const real = Number(isRealRoot(b)) - Number(isRealRoot(a));
    if (real !== 0) return real;
    const hasChildren = Number(targeted.has(rootPart(b)) || members(b).length > 1) - Number(targeted.has(rootPart(a)) || members(a).length > 1);
    if (hasChildren !== 0) return hasChildren;
    const size = stitches(b) - stitches(a);
    if (size !== 0) return size;
    return rootPart(a) - rootPart(b);
  });
  const main = ranked[0] !== undefined && isRealRoot(ranked[0]) ? ranked[0] : undefined;

  /**
   * Which way the toy looks, horizontal: where its eyes look (all eyes on the main group
   * together — a pair, or each eye a placement of its own), else the front of the main
   * part's widest round.
   */
  const viewFront = (g: string): Vec3 => {
    let look: Vec3 = [0, 0, 0];
    let eyes = 0;
    for (const { placement, target } of decorations) {
      if (placement.kind !== "eyes") continue;
      const key = instanceKey(target, 0);
      const at = local.get(key);
      if (!at || groupOf.get(key) !== g) continue;
      const a = placementAnchor(modelOf(target, 0)!.graph, placement.row, placement.angle);
      if (!a) continue;
      look = add(look, rotate(at.transform.rotation, a.normal));
      eyes++;
    }
    const h: Vec3 = [look[0], 0, look[2]];
    if (eyes > 0 && length(h) > 0.2 * eyes) return normalize(h);
    const graph = rootModel(g).graph;
    let widest: string | undefined;
    let most = -1;
    for (const r of fabricRows(graph)) {
      if (isRound(r) && r.ids.length > most) {
        most = r.ids.length;
        widest = r.row.rowId;
      }
    }
    return frontAt(graph, widest);
  };

  // Optionally turn everything so the main part faces the viewer (+Z).
  if (opts.faceFront && main !== undefined) {
    const f = viewFront(main);
    // Rotation about Y taking (fx, 0, fz) to (0, 0, 1).
    const spin: RigidTransform = { rotation: [f[2], 0, -f[0], 0, 1, 0, f[0], 0, f[2]], translation: [0, 0, 0] };
    for (const [key, value] of local) if (value) local.set(key, { ...value, transform: composeTransforms(spin, value.transform) });
  }

  // 5. World transforms: the main group in place, the others beside it, left to right.
  const world = new Map<string, RigidTransform>();
  const boundsOf = (keys: string[], shift: RigidTransform) => {
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const key of keys) {
      const inst = byKey.get(key)!;
      const t = composeTransforms(shift, local.get(key)?.transform ?? IDENTITY_TRANSFORM);
      const g = modelOf(inst.part, inst.copy)!.graph;
      for (let i = 0; i < g.nodes.length; i++) {
        const p = applyTransform(t, P(g, i));
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k]!, p[k]!);
          max[k] = Math.max(max[k]!, p[k]!);
        }
      }
    }
    return { min, max };
  };
  const keysOf = (g: string) => members(g).map((d) => instanceKey(d.part, d.copy));
  let cursor = 0;
  let floor = 0;
  if (main !== undefined) {
    const b = boundsOf(keysOf(main), IDENTITY_TRANSFORM);
    cursor = b.max[0] + gap;
    floor = b.min[1];
    for (const key of keysOf(main)) world.set(key, local.get(key)!.transform);
  }
  for (const g of ranked.slice(main === undefined ? 0 : 1)) {
    const keys = keysOf(g);
    const b = boundsOf(keys, IDENTITY_TRANSFORM);
    const shift: RigidTransform = {
      rotation: IDENTITY_TRANSFORM.rotation,
      translation: [cursor - b.min[0], floor - b.min[1], -(b.min[2] + b.max[2]) / 2],
    };
    for (const key of keys) world.set(key, composeTransforms(shift, local.get(key)?.transform ?? IDENTITY_TRANSFORM));
    cursor += b.max[0] - b.min[0] + gap;
  }

  // Patches lie on the surface they are sewn to (not a joined copy: the join decides).
  const drapes = new Map<string, Float32Array>();
  for (const d of drawn) {
    const key = instanceKey(d.part, d.copy);
    const T = world.get(key);
    if (!d.assignment || !T || !local.get(key) || joinedModel.has(key)) continue;
    const model = modelOf(d.part, d.copy);
    const cover = d.assignment.placement.kind === "cover";
    if (!model || !(cover || isPatch(model))) continue;
    const t = d.assignment.target;
    const tKey = instanceKey(t, targetCopy(t, d.copy));
    const TT = world.get(tKey);
    const targetModel = modelOf(t, targetCopy(t, d.copy));
    if (!TT || !targetModel) continue;
    if (cover) {
      // A part pulled over stretches over its target where it is too small.
      const clearance = COVER_CLEARANCE * model.graph.gauge.stitchWidthMm;
      drapes.set(key, fitOffsets(model.graph, T, targetModel.graph, TT, d.assignment.placement.row, clearance));
      continue;
    }
    const axis = normalize(rotate(T.rotation, [0, 1, 0]));
    drapes.set(key, drapeOffsets(model.graph, T, targetModel.graph, TT, axis, PATCH_CLEARANCE * model.graph.gauge.stitchWidthMm));
  }

  const instances: PartInstance[] = ranked.flatMap((g, group) =>
    members(g).map((d): PartInstance => {
      const key = instanceKey(d.part, d.copy);
      const inst: PartInstance = {
        part: d.part,
        copy: d.copy,
        mirrored: d.assignment?.mirrored ?? false,
        placed: main !== undefined && group === 0 && local.get(key) !== null,
        group,
        transform: world.get(key)!,
      };
      if (d.assignment && local.get(key)) inst.placement = d.assignment.placement.id;
      if (joinedModel.has(key)) inst.joined = true;
      const drape = drapes.get(key);
      if (drape) inst.drape = drape;
      return inst;
    }),
  );
  instances.sort((a, b) => a.part - b.part || a.copy - b.copy);

  // 6. Eyes and embroidery, on copy 1 of their target.
  const eyes: EyeInstance[] = [];
  const marks: MarkInstance[] = [];
  for (const { placement, target } of decorations) {
    const T = world.get(instanceKey(target, 0));
    if (!T) continue;
    const model = modelOf(target, 0)!;
    const drape = drapes.get(instanceKey(target, 0));
    const at = (angle: number) => {
      const a = localAnchor(model, placement.row, angle, false);
      if (!a) return null;
      // On a laid-on patch the detail moves with the stitch under it.
      const position = add(applyTransform(T, a.point), drapeAt(model.graph, drape, a.point));
      return { position, normal: normalize(rotate(T.rotation, a.normal)) };
    };
    if (placement.kind === "eyes") {
      const spacing = placement.spacing ?? 0;
      const half = spacing > 0 ? ((spacing / 2) / rowStitches(model.graph, placement.row)) * 360 : 0;
      const angles = half > 0 ? [placement.angle - half, placement.angle + half] : [placement.angle];
      for (const angle of angles) {
        const a = at(angle);
        if (a) eyes.push({ placement: placement.id, ...a, diameter: placement.size ?? defaultEye });
      }
    } else {
      const a = at(placement.angle);
      if (!a) continue;
      const size = placement.size ?? defaultMark;
      const shape = placement.shape ?? "dot";
      // The frame: a chord across a few degrees of the round gives "right" and mm per degree.
      const left = at(placement.angle - MARK_PROBE_DEG);
      const right0 = at(placement.angle + MARK_PROBE_DEG);
      let right: Vec3 = left && right0 ? normalize(reject(sub(right0.position, left.position), a.normal)) : [0, 0, 0];
      if (length(right) < 0.5) right = fallbackRight(a.normal);
      let up = normalize(cross(a.normal, right));
      // Upright in the scene: on a disc sewn flat onto the toy (a yolk, a face patch) the round
      // runs the other way round as seen from outside, and "up" would point down — a smile
      // would frown. Turn the frame half round about the normal (right and up both flip, so
      // it stays right-handed); the path is symmetric across the round.
      if (up[1] < -UPRIGHT_TOLERANCE) {
        right = scale(right, -1);
        up = scale(up, -1);
      }
      const mark: MarkInstance = { placement: placement.id, ...a, size, shape, right, up };
      if (placement.color !== undefined) mark.color = placement.color;
      if (shape === "line" || shape === "smile") {
        const chord = left && right0 ? length(sub(right0.position, left.position)) : 0;
        mark.path = threadPath(shape, size, a, right, up, chord / (2 * MARK_PROBE_DEG), at, placement.angle);
      }
      marks.push(mark);
    }
  }

  return { instances, eyes, marks, findings };
}

// ---------------------------------------------------------------------------
// Picking: a stitch → the placement that sits there
// ---------------------------------------------------------------------------

/** Placement coordinates of a point: its row and its angle (see `placementAnchor`). */
export interface NodeAnchor {
  rowId: string;
  angleDeg: number;
}

/** Angle in (−180, 180]. */
function wrapDegrees(a: number): number {
  let x = a % 360;
  if (x <= -180) x += 360;
  if (x > 180) x -= 360;
  return x;
}

/** Per row: what turns a stitch position into an angle. */
function rowAngleOf(graph: StitchGraph, row: GraphRow): ((p: Vec3) => number) | null {
  const ids = fabricIds(graph, row);
  if (ids.length === 0) return null;
  if (row.closed && ids.length >= 3) {
    const c = centroid(graph, ids);
    const s = P(graph, ids[0]!);
    const phiStart = Math.atan2(s[2] - c[2], s[0] - c[0]);
    // Inverse of `placementAnchor`: phi = phiStart + π − angle.
    return (p) => wrapDegrees(((phiStart + Math.PI - Math.atan2(p[2] - c[2], p[0] - c[0])) * 180) / Math.PI);
  }
  let minX = Infinity;
  let maxX = -Infinity;
  for (const id of ids) {
    minX = Math.min(minX, P(graph, id)[0]);
    maxX = Math.max(maxX, P(graph, id)[0]);
  }
  const w = maxX - minX;
  return (p) => (w > 1e-9 ? Math.min(180, Math.max(-180, ((p[0] - minX) / w - 0.5) * 360)) : 0);
}

/**
 * The placement coordinates of stitch `nodeId` of a relaxed part (canonical pose): its row
 * and the angle at which `placementAnchor(graph, rowId, angle)` finds it — the inverse used
 * to create a placement by clicking a stitch. Lifts and the magic ring take the position of
 * their row's nearest fabric stitch. `null` for unknown nodes and rows without stitches.
 */
export function anchorOfNode(graph: StitchGraph, nodeId: number): NodeAnchor | null {
  const node = graph.nodes[nodeId];
  if (!node) return null;
  const row = graph.rows.find((r) => r.rowId === node.rowId);
  if (!row) return null;
  const angleOf = rowAngleOf(graph, row);
  if (!angleOf) return null;
  let p = P(graph, nodeId);
  if (!isFabricNode(node)) {
    let best = Infinity;
    let nearest = p;
    for (const id of fabricIds(graph, row)) {
      const d = length(sub(P(graph, id), p));
      if (d < best) {
        best = d;
        nearest = P(graph, id);
      }
    }
    p = nearest;
  }
  return { rowId: row.rowId, angleDeg: angleOf(p) };
}

/**
 * `anchorOfNode` for every node at once (angles in degrees, `NaN` where there is none), for
 * picking without the graph: the row of a node is `node.rowId`.
 */
export function nodeAnchorAngles(graph: StitchGraph): Float32Array {
  const out = new Float32Array(graph.nodes.length).fill(Number.NaN);
  for (const row of graph.rows) {
    const angleOf = rowAngleOf(graph, row);
    if (!angleOf) continue;
    const fabric = fabricIds(graph, row);
    for (let id = row.firstNode; id < row.firstNode + row.nodeCount; id++) {
      if (isFabricNode(graph.nodes[id]!)) out[id] = angleOf(P(graph, id));
      else {
        let best = Infinity;
        let angle = Number.NaN;
        for (const f of fabric) {
          const d = length(sub(P(graph, f), P(graph, id)));
          if (d < best) {
            best = d;
            angle = angleOf(P(graph, f));
          }
        }
        out[id] = angle;
      }
    }
  }
  return out;
}
