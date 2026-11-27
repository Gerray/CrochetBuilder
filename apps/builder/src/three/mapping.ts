/**
 * Pure helpers of the model view — no Three.js, no DOM — so they are unit-testable:
 * row highlight colours, stitch picking (hit → node → row), framing and grid placement.
 */

/**
 * Mesh as the view consumes it: the engine's `toMesh` arrays plus the row of every graph
 * node. `PreviewModel` (src/preview/protocol.ts) satisfies it; a standalone viewer can build
 * one from `toMesh` + `nodeRows`.
 */
export interface ViewMesh {
  /** `"triangles"` (surface, tube) or `"points"`. */
  primitive: "triangles" | "points";
  /** xyz per vertex, mm. */
  positions: Float32Array;
  /** Unit normal per vertex. */
  normals: Float32Array;
  /** Triangle indices (3 per triangle); ignored for points. */
  indices: Uint32Array;
  /** Graph node of every vertex. */
  nodeIndex: Uint32Array;
  /** Per graph node: index into `rowIds`. */
  nodeRow: Uint32Array;
  /** Row ids, indexed by `nodeRow`. */
  rowIds: readonly string[];
  /**
   * Per graph node: index into `paletteIds` (format v2 colours, engine `nodeColorIndices`).
   * Without it the piece has one yarn colour.
   */
  nodeColor?: ArrayLike<number>;
  /**
   * The palette ids `nodeColor` indexes, as the model was computed with them. The view looks
   * the display colours up by id, so a palette edited meanwhile never paints wrong colours.
   */
  paletteIds?: readonly string[];
  /** Stitch width in mm — the size of a point in `"points"` style. Default 5. */
  stitchWidthMm?: number;
  /**
   * Per vertex: how open it is to light, 0–1 (engine `MeshData.occlusion`, the `"stitches"`
   * style). Multiplies the vertex colour, so the crevices between stitches read darker.
   */
  occlusion?: Float32Array;
  /**
   * The opaque fabric under the stitches (engine `MeshData.body`, the `"stitches"` style):
   * drawn in a darker shade of each stitch's yarn, and picked like the yarn, so a click
   * between two stitches selects the stitch there.
   */
  body?: MeshBody;
}

/** Surface arrays of a `ViewMesh.body`, with the graph node of every vertex. */
export interface MeshBody {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  nodeIndex: Uint32Array;
}

export type Vec3 = [number, number, number];
export type Rgb = [number, number, number];

/** Axis-aligned bounds of the mesh vertices (mm). */
export interface Bounds {
  min: Vec3;
  max: Vec3;
}

export function meshBounds(positions: Float32Array): Bounds {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k]!;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  if (min[0] === Infinity) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

/** Index of `rowId` in the mesh's row list, -1 when the row has no stitches in the model. */
export function rowIndexOf(mesh: Pick<ViewMesh, "rowIds">, rowId: string | null): number {
  return rowId === null ? -1 : mesh.rowIds.indexOf(rowId);
}

/** Indices of `rowIds` in the mesh's row list (rows without stitches in the model are left out). */
export function rowIndicesOf(mesh: Pick<ViewMesh, "rowIds">, rowIds: string | readonly string[] | null): number[] {
  if (rowIds === null) return [];
  const list = typeof rowIds === "string" ? [rowIds] : rowIds;
  return list.map((id) => mesh.rowIds.indexOf(id)).filter((i) => i >= 0);
}

/**
 * Vertex colours (linear RGB, 3 floats per vertex): `highlight` for the vertices of the row
 * with index `row` (or of all rows in a list — a group "Runde 7–12"), `base` for all others.
 * Writes into `out` when it has the right length.
 */
export function vertexColors(
  mesh: Pick<ViewMesh, "nodeIndex" | "nodeRow" | "nodeColor">,
  row: number | readonly number[],
  base: Rgb,
  highlight: Rgb,
  out?: Float32Array,
): Float32Array {
  return meshColors(mesh, { base, highlight, rows: typeof row === "number" ? [row] : row }, out);
}

/** Share of the highlight colour in a highlighted stitch of a coloured piece. */
export const HIGHLIGHT_MIX = 0.4;

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const distance = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/**
 * The colour of a highlighted stitch in yarn colour `base`: a tint of the highlight colour
 * (`HIGHLIGHT_MIX`) plus a change of lightness — darker on light yarn, lighter on dark yarn —
 * so the row reads as "this colour, marked" rather than as another yarn colour. Where that
 * is still too close to the yarn (a yarn near the highlight colour) the lightness change is
 * made stronger, so the row never disappears in it.
 */
export function highlightOn(base: Rgb, highlight: Rgb): Rgb {
  const tinted = mix(base, highlight, HIGHLIGHT_MIX);
  const light = luminance(base) > 0.35;
  const cued = light ? mix(tinted, [0, 0, 0], 0.25) : mix(tinted, [1, 1, 1], 0.3);
  if (distance(cued, base) >= 0.18) return cued;
  return light ? mix(base, [0, 0, 0], 0.6) : mix(base, [1, 1, 1], 0.65);
}

/**
 * Display colours (CSS) for a mesh's `nodeColor` indices: its `paletteIds` looked up in
 * `colors` (palette id → CSS colour); an id missing there (a colour deleted meanwhile) gets
 * `fallback`. Empty for a mesh without colours.
 */
export function meshPalette(
  mesh: Pick<ViewMesh, "nodeColor" | "paletteIds">,
  colors: Readonly<Record<string, string>>,
  fallback: string,
): string[] {
  if (!mesh.nodeColor || !mesh.paletteIds) return [];
  return mesh.paletteIds.map((id) => (Object.prototype.hasOwnProperty.call(colors, id) ? colors[id]! : fallback));
}

/** The body under the stitches: a darker shade of the yarn, like the shadowed fabric between them. */
export const shade = (c: Rgb): Rgb => [c[0] * 0.26, c[1] * 0.23, c[2] * 0.21];

/**
 * Vertex colours of a mesh's `body` (3 floats per body vertex): every vertex in a shade of
 * its stitch's colour as `meshColors` gives it (yarn, palette colour, highlight).
 */
export function bodyColors(
  mesh: Pick<ViewMesh, "nodeColor" | "nodeRow" | "body">,
  opts: ColorOptions,
  out?: Float32Array,
): Float32Array {
  const nodeIndex = mesh.body?.nodeIndex ?? new Uint32Array(0);
  const colors = meshColors({ nodeIndex, nodeRow: mesh.nodeRow, ...(mesh.nodeColor ? { nodeColor: mesh.nodeColor } : {}) }, opts, out);
  for (let i = 0; i < colors.length; i += 3) {
    const [r, g, b] = shade([colors[i]!, colors[i + 1]!, colors[i + 2]!]);
    colors[i] = r;
    colors[i + 1] = g;
    colors[i + 2] = b;
  }
  return colors;
}

export interface ColorOptions {
  /** Yarn colour without a palette (and for palette indices outside it). */
  base: Rgb;
  /** Colours (linear RGB) indexed by `nodeColor` (the mesh's `paletteIds` in order); empty: one yarn colour. */
  palette?: readonly Rgb[];
  /** Rows (indices into `rowIds`) to highlight; -1 entries are ignored. */
  rows?: readonly number[];
  highlight: Rgb;
}

/**
 * Vertex colours (linear RGB, 3 floats per vertex) of a mesh: each stitch in its palette
 * colour (`mesh.nodeColor` with `palette`), else in `base`; stitches of the highlighted rows
 * in `highlight` — on a coloured piece blended with their yarn colour (`highlightOn`); all of
 * it times the mesh's `occlusion`, when it has one. Writes into `out` when it has the right
 * length. Reusable for any view that shows a
 * `ViewMesh` (preview, viewer, PDF image, assembled parts).
 */
export function meshColors(
  mesh: Pick<ViewMesh, "nodeIndex" | "nodeRow" | "nodeColor" | "occlusion">,
  opts: ColorOptions,
  out?: Float32Array,
): Float32Array {
  const n = mesh.nodeIndex.length;
  const colors = out && out.length === 3 * n ? out : new Float32Array(3 * n);
  const rows = new Set(opts.rows ?? []);
  rows.delete(-1);
  const palette = opts.palette ?? [];
  const coloured = palette.length > 0 && mesh.nodeColor !== undefined;
  // One highlight colour per palette entry (and the plain one), computed once.
  const lit = coloured ? palette.map((c) => highlightOn(c, opts.highlight)) : [];
  const occlusion = mesh.occlusion && mesh.occlusion.length === n ? mesh.occlusion : undefined;
  for (let v = 0; v < n; v++) {
    const node = mesh.nodeIndex[v]!;
    const index = coloured ? (mesh.nodeColor![node] ?? 0) : -1;
    const own = coloured ? palette[index] : undefined;
    const on = rows.size > 0 && rows.has(mesh.nodeRow[node]!);
    const c = on ? (own ? lit[index]! : opts.highlight) : (own ?? opts.base);
    const o = occlusion ? (occlusion[v] ?? 1) : 1;
    colors[3 * v] = c[0] * o;
    colors[3 * v + 1] = c[1] * o;
    colors[3 * v + 2] = c[2] * o;
  }
  return colors;
}

/** What a raycast reports (a subset of Three's `Intersection`). */
export interface HitLike {
  point: { x: number; y: number; z: number };
  /** Triangle hit: its three vertex indices. */
  face?: { a: number; b: number; c: number } | null;
  /** Points hit: the vertex index. */
  index?: number;
}

/** Vertex nearest to the hit: the triangle corner closest to the hit point, or the point. */
export function vertexForHit(mesh: Pick<ViewMesh, "positions" | "primitive">, hit: HitLike): number | null {
  if (mesh.primitive === "points" || !hit.face) {
    return hit.index !== undefined && 3 * hit.index < mesh.positions.length ? hit.index : null;
  }
  let best: number | null = null;
  let bestD = Infinity;
  for (const v of [hit.face.a, hit.face.b, hit.face.c]) {
    if (3 * v + 2 >= mesh.positions.length) continue;
    const dx = mesh.positions[3 * v]! - hit.point.x;
    const dy = mesh.positions[3 * v + 1]! - hit.point.y;
    const dz = mesh.positions[3 * v + 2]! - hit.point.z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestD) {
      bestD = d;
      best = v;
    }
  }
  return best;
}

export interface PickResult {
  rowId: string;
  /** Graph node (stitch) under the pointer. */
  node: number;
}

/** Hit → vertex → graph node → row. */
export function pickFromHit(mesh: ViewMesh, hit: HitLike): PickResult | null {
  const v = vertexForHit(mesh, hit);
  if (v === null) return null;
  const node = mesh.nodeIndex[v];
  if (node === undefined) return null;
  const rowId = mesh.rowIds[mesh.nodeRow[node] ?? -1];
  return rowId === undefined ? null : { rowId, node };
}

/** Hit on the body → its vertex nearest to the hit → node → row. */
export function pickFromBody(mesh: Pick<ViewMesh, "body" | "nodeRow" | "rowIds">, hit: HitLike): PickResult | null {
  if (!mesh.body) return null;
  const v = vertexForHit({ positions: mesh.body.positions, primitive: "triangles" }, hit);
  if (v === null) return null;
  const node = mesh.body.nodeIndex[v];
  if (node === undefined) return null;
  const rowId = mesh.rowIds[mesh.nodeRow[node] ?? -1];
  return rowId === undefined ? null : { rowId, node };
}

/**
 * Which of two raycast results is what the user sees: the nearer one. The body is opaque, so
 * yarn behind it (the far side of the piece) never wins; yarn in front of it always does.
 */
export function choosePick(
  yarn: { pick: PickResult; distance: number } | null,
  body: { pick: PickResult; distance: number } | null,
): PickResult | null {
  if (!body) return yarn?.pick ?? null;
  if (!yarn) return body.pick;
  return body.distance < yarn.distance ? body.pick : yarn.pick;
}

/**
 * Axis (0 = X, 1 = Y, 2 = Z) along which the piece is flat, or -1 for a 3D piece. Flat means
 * the thinnest extent is under a quarter of the next thinnest: a disc (rounds, lying in XZ)
 * is flat along Y, a worked rectangle (rows, in XY) along Z.
 */
export function flatAxis(bounds: Bounds): number {
  const ext = [0, 1, 2].map((k) => bounds.max[k]! - bounds.min[k]!);
  const order = [0, 1, 2].sort((a, b) => ext[a]! - ext[b]!);
  const thin = order[0]!;
  return ext[thin]! < 0.25 * ext[order[1]!]! ? thin : -1;
}

export interface Framing {
  target: Vec3;
  position: Vec3;
  /** Radius of the bounding sphere used for framing (mm, at least `minRadius`). */
  radius: number;
  near: number;
  far: number;
}

const VIEW_DIRECTIONS: Record<number, Vec3> = {
  [-1]: [0.6, 0.45, 1], // 3D: from the front, a little from the right and above
  0: [1, 0.3, 0.25],
  1: [0.3, 1, 0.75], // disc: mostly from above
  2: [0.2, 0.25, 1], // flat rows: from the front
};

/**
 * View direction for a piece that faces the viewer (+Z): an assembled toy turned to show its
 * face. Head-on and a little from above, so the face sits in the middle and both eyes read.
 */
export const FACE_VIEW: Vec3 = [0, 0.3, 1];

/**
 * Camera placement that shows the whole piece: the bounding sphere fits the narrower of the
 * two fields of view with a margin, looking along a direction that suits the piece's shape.
 * `front`: the direction to use for a 3D piece instead of the default three-quarter view
 * (flat pieces keep theirs).
 */
export function frameCamera(
  bounds: Bounds,
  fovDeg: number,
  aspect: number,
  minRadius = 15,
  margin = 1.0,
  front?: Vec3,
): Framing {
  const target: Vec3 = [0, 1, 2].map((k) => (bounds.min[k]! + bounds.max[k]!) / 2) as Vec3;
  const half = [0, 1, 2].map((k) => (bounds.max[k]! - bounds.min[k]!) / 2);
  const radius = Math.max(minRadius, Math.hypot(half[0]!, half[1]!, half[2]!));
  const vfov = (fovDeg * Math.PI) / 180;
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * Math.max(aspect, 1e-3));
  const distance = (radius * margin) / Math.sin(Math.min(vfov, hfov) / 2);
  const axis = flatAxis(bounds);
  const dir = axis === -1 && front ? front : VIEW_DIRECTIONS[axis]!;
  const len = Math.hypot(...dir);
  const position: Vec3 = [0, 1, 2].map((k) => target[k]! + (dir[k]! / len) * distance) as Vec3;
  return { target, position, radius, near: Math.max(0.1, distance / 100), far: distance * 20 };
}

export interface GridPlacement {
  /** Axis the grid is perpendicular to (1 = ground plane XZ, 2 = backdrop XY, 0 = YZ). */
  normalAxis: number;
  /** Centre of the grid (mm). */
  center: Vec3;
  /** Edge length (mm), a whole number of cells. */
  size: number;
  /** Cells per edge. */
  divisions: number;
}

/**
 * A 1-cm grid behind or under the piece: perpendicular to its flat axis (a rectangle gets a
 * backdrop, a disc a floor), under a 3D piece. It covers the piece plus one cell on every
 * side and sits just outside the piece so it never cuts through it.
 */
export function gridPlacement(bounds: Bounds, cellMm = 10, maxDivisions = 200): GridPlacement {
  const flat = flatAxis(bounds);
  const normalAxis = flat === -1 ? 1 : flat;
  const inPlane = [0, 1, 2].filter((k) => k !== normalAxis);
  const extent = Math.max(...inPlane.map((k) => bounds.max[k]! - bounds.min[k]!));
  const divisions = Math.min(maxDivisions, Math.max(2, Math.ceil(extent / cellMm) + 2));
  const center: Vec3 = [0, 1, 2].map((k) => (bounds.min[k]! + bounds.max[k]!) / 2) as Vec3;
  center[normalAxis] = bounds.min[normalAxis]! - Math.max(0.5, 0.02 * extent);
  return { normalAxis, center, size: divisions * cellMm, divisions };
}

export interface StagePlacement {
  /** Axis the floor is perpendicular to (as `gridPlacement`). */
  normalAxis: number;
  /** Centre of the floor, just outside the piece (mm). */
  center: Vec3;
  /** Unit normal of the floor, pointing at the piece. */
  normal: Vec3;
  /** Edge length of the floor plane (mm). */
  size: number;
  /** Half the extent of the piece in the floor's plane (mm): what the shadow must cover. */
  reach: number;
  /** Where the light that casts the contact shadow stands (straight over the floor's centre). */
  light: Vec3;
}

/**
 * The floor the piece stands on and the light that casts its soft contact shadow: the same
 * plane as the grid (`gridPlacement`), the light straight above it on the piece's side, far
 * enough to see the whole piece.
 */
export function stagePlacement(bounds: Bounds): StagePlacement {
  const grid = gridPlacement(bounds);
  const axis = grid.normalAxis;
  const inPlane = [0, 1, 2].filter((k) => k !== axis);
  const reach = Math.max(1, ...inPlane.map((k) => (bounds.max[k]! - bounds.min[k]!) / 2));
  const depth = Math.max(1, bounds.max[axis]! - bounds.min[axis]!);
  const normal: Vec3 = [0, 0, 0];
  normal[axis] = 1;
  const light: Vec3 = [...grid.center];
  light[axis] = grid.center[axis]! + depth + 4 * reach;
  return { normalAxis: axis, center: grid.center, normal, size: 8 * reach, reach, light };
}
