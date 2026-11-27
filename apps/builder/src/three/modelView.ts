/**
 * Model view — a small, framework-free Three.js viewer for a crocheted piece.
 *
 * Used by the builder's preview (through the React wrapper `ModelCanvas.tsx`) and meant to
 * be reused as is by the standalone viewer page and for PDF snapshots. It owns a renderer,
 * a small studio (soft fill, key and rim light, a floor with a soft contact shadow, an
 * optional 1-cm grid), OrbitControls; it knows nothing about patterns: it shows a `ViewMesh`
 * (engine `toMesh` arrays + the row of every node) and, under the stitches, its opaque body.
 *
 *   const view = createModelView(canvas, { style: { background: "#fff" } });
 *   view.setMesh(mesh);            // first mesh frames the camera
 *   view.setHighlight(rowId);      // colours that row's stitches
 *   const hit = view.pick(e.clientX, e.clientY); // → { rowId, node } | null
 *   const png = view.snapshot({ width: 1200 }); // data URL; size optional
 *   view.dispose();
 *
 * Camera: while the user has not moved the camera the view follows the piece — each new
 * mesh is framed (smoothly). Dragging or zooming stops that (a click does not, nor do the
 * view's own camera moves); `resetView()` frames again and resumes following. A mesh that
 * no longer fits the view is framed anyway. Pixel-ratio changes (another screen) are
 * picked up automatically.
 *
 * Throws `WebGLUnavailableError` when no WebGL context can be created.
 * Units: millimetres. Rendering is on demand (only when something changed).
 */

import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  DataTexture,
  DirectionalLight,
  DoubleSide,
  GridHelper,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Raycaster,
  RGBAFormat,
  Scene,
  Matrix4,
  ShadowMaterial,
  SphereGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  VSMShadowMap,
  WebGLRenderer,
  type Intersection,
  type Material,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { createGrid, linearRgb, toBufferGeometry } from "./geometry.js";
import { CameraFollow, snapshotSize, watchPixelRatio, type SnapshotOptions } from "./viewport.js";
import {
  bodyColors,
  choosePick,
  frameCamera,
  gridPlacement,
  meshBounds,
  meshColors,
  meshPalette,
  pickFromBody,
  pickFromHit,
  rowIndicesOf,
  stagePlacement,
  type Bounds,
  type Framing,
  type PickResult,
  type Rgb,
  type ViewMesh,
} from "./mapping.js";

export type { PickResult, ViewMesh } from "./mapping.js";
export type { SnapshotOptions } from "./viewport.js";

/** Visual settings; every field can be changed later with `setStyle`. */
export interface ModelViewStyle {
  /** Canvas background (CSS colour). */
  background: string;
  /** Yarn colour (the whole piece without a palette). */
  yarn: string;
  /**
   * Palette colours: id → CSS colour. A mesh with `nodeColor` shows every stitch in the
   * colour of its `paletteIds` entry (looked up by id; unknown ids in `yarn`). Empty (default)
   * or a mesh without `nodeColor`: the piece is in `yarn`.
   */
  colors: Readonly<Record<string, string>>;
  /** Colour of the highlighted row. */
  highlight: string;
  /** Grid line colour. */
  grid: string;
  /** Show the 1-cm grid (off by default: the piece stands on a plain floor). */
  showGrid: boolean;
  /** Grey the model out (e.g. it is outdated because the pattern exceeds the budget). */
  dimmed: boolean;
}

export const DEFAULT_STYLE: ModelViewStyle = {
  background: "#ffffff",
  yarn: "#e7b48f",
  colors: {},
  // Fallbacks when no theme is available (tests, snapshots): the light tokens.
  highlight: "#2f9e96",
  grid: "#d6d6da",
  showGrid: false,
  dimmed: false,
};

export interface ModelViewOptions {
  style?: Partial<ModelViewStyle>;
  /** Upper bound of the device pixel ratio used for rendering (default 2). */
  maxPixelRatio?: number;
  /** Follow the canvas size with a ResizeObserver (default true). Else call `resize()`. */
  autoResize?: boolean;
  /** Vertical field of view in degrees (default 35). */
  fov?: number;
  /**
   * View direction for 3D pieces (see `frameCamera`): `FACE_VIEW` for a scene turned to face
   * the viewer (the assembly). Default: the three-quarter view.
   */
  viewDirection?: readonly [number, number, number];
}

export interface ModelView {
  /** Show a mesh (or nothing). The first mesh, and every mesh while following, is framed. */
  setMesh(mesh: ViewMesh | null): void;
  /**
   * Highlight the stitches of one row, or of several (a group "Runde 7–12"); null: none.
   * Unknown rows highlight nothing.
   */
  setHighlight(rowIds: string | readonly string[] | null): void;
  /** Change colours, grid or dimming. */
  setStyle(style: Partial<ModelViewStyle>): void;
  /** Frame the current mesh and follow new meshes again. */
  resetView(): void;
  /** Re-read the canvas size (automatic unless `autoResize: false`). */
  resize(): void;
  /** Stitch under a client (viewport) coordinate, or null. */
  pick(clientX: number, clientY: number): PickResult | null;
  /**
   * The current view as a data URL (default PNG), optionally rendered at another pixel size
   * (e.g. for a PDF). The piece alone: without the floor and its shadow (and without the grid),
   * so a snapshot crops to the piece. Null after `dispose()`.
   */
  snapshot(opts?: SnapshotOptions): string | null;
  /** Camera state (for tests and to restore a view). */
  cameraState(): { position: [number, number, number]; target: [number, number, number]; following: boolean };
  /** Release GPU resources, listeners and the WebGL context. The view is unusable after. */
  dispose(): void;
  /**
   * Assembly ("Montage"): small spheres on the model — safety eyes (dark, glossy) and
   * embroidered marks. They are not picked and do not change the framing. Empty: none.
   */
  setSpheres(spheres: readonly ViewSphere[]): void;
}

type V3 = [number, number, number];

/**
 * A detail drawn on the model (see `ModelView.setSpheres`):
 *   - `eye`: a glossy black sphere, `radius` mm, centred at `center`;
 *   - `mark`: an embroidered spot, a sphere mostly sunk into the fabric (`normal`: outwards);
 *   - `thread`: an embroidered line or mouth, a round thread of `radius` mm along `path`
 *     (points on the surface), lifted by half its thickness along `normal`;
 *   - `patch`: a flat oval (cheek), `radius` mm wide across `right` and 0.65 of that along
 *     `up`, lying on the surface at `center`.
 * `color` is a palette colour id (`ModelViewStyle.colors`); without one, or with an unknown
 * one, a spot is pink, thread dark and a patch soft pink. On the stitch look embroidery is
 * lifted onto the stitches (`DETAIL_LIFT`).
 */
export interface ViewSphere {
  center: V3;
  /** mm */
  radius: number;
  kind: "eye" | "mark" | "thread" | "patch";
  color?: string;
  path?: V3[];
  normal?: V3;
  right?: V3;
  up?: V3;
}

/** Colours of embroidery without a palette colour: a spot keeps its old pink, thread is dark. */
const MARK_COLOR = "#c9788c";
const THREAD_COLOR = "#2b2523";
const PATCH_COLOR = "#eda3ad";
/** Embroidery lift above the relaxed surface on the stitch look, in stitch widths. */
const DETAIL_LIFT = 0.3;

export class WebGLUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("WebGL ist in diesem Browser nicht verfügbar.");
    this.name = "WebGLUnavailableError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** Round sprite for the points style (white disc with a soft edge). */
function discTexture(size = 32): DataTexture {
  const data = new Uint8Array(size * size * 4);
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - r, y + 0.5 - r) / r;
      const a = Math.max(0, Math.min(1, (1 - d) * 6));
      const i = 4 * (y * size + x);
      data[i] = data[i + 1] = data[i + 2] = 255;
      data[i + 3] = Math.round(255 * a);
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

/** Soft round spot (white, alpha falling off to the rim) for the floor under the piece. */
function spotTexture(size = 64): DataTexture {
  const data = new Uint8Array(size * size * 4);
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.min(1, Math.hypot(x + 0.5 - r, y + 0.5 - r) / r);
      const i = 4 * (y * size + x);
      data[i] = data[i + 1] = data[i + 2] = 255;
      data[i + 3] = Math.round(255 * (1 - d * d) ** 2);
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

/** Relative luminance of a linear RGB colour. */
const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

const FOLLOW_MS = 350;
const easeOut = (t: number) => 1 - (1 - t) ** 3;

export function createModelView(canvas: HTMLCanvasElement, opts: ModelViewOptions = {}): ModelView {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "low-power" });
  } catch (err) {
    throw new WebGLUnavailableError(err);
  }

  let style: ModelViewStyle = { ...DEFAULT_STYLE, ...opts.style };
  const maxPixelRatio = opts.maxPixelRatio ?? 2;

  const scene = new Scene();
  const camera = new PerspectiveCamera(opts.fov ?? 35, 1, 0.5, 5000);
  camera.position.set(60, 50, 100);

  // Studio light: a broad sky/floor fill, a soft warm key from the viewer's upper left, a cool
  // fill from the right and a faint rim from behind — key, fill and rim follow the camera, so
  // the piece always looks lit the same way. (No environment map: on software rendering it
  // costs more than the whole piece, and on matte yarn it adds little.)
  const hemi = new HemisphereLight(0xffffff, 0x8a8078, 1.05);
  const key = new DirectionalLight(0xfff4e8, 1.9);
  key.position.set(-0.9, 1.1, 0.8);
  const fill = new DirectionalLight(0xe8f0ff, 0.45);
  fill.position.set(1, 0.2, 0.6);
  const rim = new DirectionalLight(0xffffff, 0.6);
  rim.position.set(0.8, 0.5, -1);
  camera.add(key, fill, rim, key.target, fill.target, rim.target);
  key.target.position.set(0, 0, -1);
  fill.target.position.set(0, 0, -1);
  rim.target.position.set(0, 0, -1);
  scene.add(hemi, camera);

  // The floor: a soft contact shadow from a light straight above the piece (fixed in the
  // scene, so the shadow is rendered once per mesh), on a faint spot of light.
  const shadows = (renderer as { shadowMap?: WebGLRenderer["shadowMap"] }).shadowMap;
  if (shadows) {
    shadows.enabled = true;
    shadows.type = VSMShadowMap;
    shadows.autoUpdate = false;
  }
  const shadowLight = new DirectionalLight(0xffffff, 0.35);
  shadowLight.castShadow = true;
  shadowLight.shadow.mapSize.set(256, 256);
  shadowLight.shadow.radius = 12;
  shadowLight.shadow.blurSamples = 16;
  shadowLight.shadow.bias = -0.0005;
  const floorGeometry = new PlaneGeometry(1, 1);
  const shadowMaterial = new ShadowMaterial({ opacity: 0.3, depthWrite: false });
  const floor = new Mesh(floorGeometry, shadowMaterial);
  floor.receiveShadow = true;
  floor.renderOrder = -1;
  const spot = spotTexture();
  const spotMaterial = new MeshBasicMaterial({ map: spot, transparent: true, depthWrite: false, toneMapped: false });
  const glow = new Mesh(floorGeometry, spotMaterial);
  glow.renderOrder = -2;
  const stage = new Group();
  stage.add(glow, floor, shadowLight, shadowLight.target);
  stage.visible = false;
  scene.add(stage);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.screenSpacePanning = true;

  // Cotton: matte with a soft sheen at grazing angles.
  const surfaceMaterial = new MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0,
    sheen: 0.8,
    sheenRoughness: 0.5,
    sheenColor: 0xffffff,
    side: DoubleSide, // open pieces and tube ends show their inside
  });
  // The body under the stitches: opaque and matte, each stitch's own yarn in shadow
  // (`bodyColors`).
  const bodyMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    side: DoubleSide, // an open piece shows its inside
  });
  const sprite = discTexture();
  const pointsMaterial = new PointsMaterial({
    vertexColors: true,
    size: 4,
    sizeAttenuation: true,
    map: sprite,
    alphaTest: 0.5,
    transparent: false,
  });

  let mesh: ViewMesh | null = null;
  let object: Mesh | Points | null = null;
  let geometry: BufferGeometry | null = null;
  let bodyObject: Mesh | null = null;
  let bounds: Bounds | null = null;
  let grid: GridHelper | null = null;
  let highlightRowIds: string | readonly string[] | null = null;
  const follow = new CameraFollow();
  let animation: { from: Framing & { start: number }; to: Framing } | null = null;
  let dirty = true;
  let frame = 0;
  let disposed = false;

  const invalidate = () => {
    dirty = true;
  };
  controls.addEventListener("change", invalidate);

  // Following ends only when the user really moves the camera (drag or wheel) — not on a
  // click, and not through the "change" events the framing animation itself causes.
  const onPointerDown = (e: PointerEvent) => follow.pointerDown(e.clientX, e.clientY);
  const onPointerMove = (e: PointerEvent) => {
    if (follow.pointerMove(e.clientX, e.clientY)) animation = null;
  };
  const onPointerUp = () => follow.pointerUp();
  const onWheel = () => {
    follow.wheel();
    animation = null;
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: true });

  function applyBackground() {
    renderer.setClearColor(style.background, 1);
    // The floor in the theme: a deeper shadow and a faint lighter spot on a dark background,
    // a light shadow and a barely darker spot on a light one.
    const bg = linearRgb(style.background);
    const dark = luminance(bg) < 0.2;
    shadowMaterial.opacity = dark ? 0.5 : 0.2;
    const lift = (c: number) => (dark ? c + (1 - c) * 0.035 : c * 0.985);
    spotMaterial.color.setRGB(lift(bg[0]), lift(bg[1]), lift(bg[2]));
    invalidate();
  }

  /** The mesh's palette colours (linear RGB), looked up by id. */
  function paletteRgb(): Rgb[] {
    return mesh ? meshPalette(mesh, style.colors, style.yarn).map(linearRgb) : [];
  }

  function applyMaterials() {
    const dim = style.dimmed;
    for (const m of [surfaceMaterial, pointsMaterial, bodyMaterial]) {
      m.color.set(dim ? 0xb0b0b0 : 0xffffff);
      m.transparent = dim;
      m.opacity = dim ? 0.45 : 1;
      m.depthWrite = !dim;
      m.needsUpdate = true;
    }
  }

  function applyColors() {
    if (!mesh || !geometry) return;
    const colors = {
      base: linearRgb(style.yarn),
      palette: paletteRgb(),
      rows: rowIndicesOf(mesh, highlightRowIds),
      highlight: linearRgb(style.highlight),
    };
    const attr = geometry.getAttribute("color");
    meshColors(mesh, colors, attr.array as Float32Array);
    attr.needsUpdate = true;
    if (bodyObject) {
      const b = bodyObject.geometry.getAttribute("color");
      bodyColors(mesh, colors, b.array as Float32Array);
      b.needsUpdate = true;
    }
    invalidate();
  }

  /** Floor, contact shadow and grid for the current bounds. */
  function rebuildStage() {
    stage.visible = bounds !== null;
    if (bounds) {
      const p = stagePlacement(bounds);
      for (const plane of [glow, floor]) {
        plane.position.set(...p.center);
        plane.scale.setScalar(p.size);
        // PlaneGeometry faces +Z; lay it into the floor's plane, facing the piece.
        plane.rotation.set(0, 0, 0);
        if (p.normalAxis === 1) plane.rotation.x = -Math.PI / 2;
        else if (p.normalAxis === 0) plane.rotation.y = Math.PI / 2;
      }
      glow.scale.setScalar(5 * p.reach);
      glow.position.addScaledVector(new Vector3(...p.normal), -0.01 * p.reach);
      shadowLight.position.set(...p.light);
      shadowLight.target.position.set(...p.center);
      const cam = shadowLight.shadow.camera;
      const half = 1.6 * p.reach;
      cam.left = -half;
      cam.right = half;
      cam.top = half;
      cam.bottom = -half;
      cam.near = 0.1;
      cam.far = 2 * Math.hypot(...p.light.map((v, k) => v - p.center[k]!));
      cam.updateProjectionMatrix();
    }
    if (shadows) shadows.needsUpdate = true;
    rebuildGrid();
  }

  function rebuildGrid() {
    if (grid) {
      scene.remove(grid);
      grid.geometry.dispose();
      (grid.material as Material).dispose();
      grid = null;
    }
    if (!bounds || !style.showGrid) return;
    grid = createGrid(gridPlacement(bounds), style.grid);
    scene.add(grid);
    invalidate();
  }

  function currentFraming(): Framing {
    return {
      target: [controls.target.x, controls.target.y, controls.target.z],
      position: [camera.position.x, camera.position.y, camera.position.z],
      radius: 0,
      near: camera.near,
      far: camera.far,
    };
  }

  function applyFraming(f: Framing) {
    controls.target.set(...f.target);
    camera.position.set(...f.position);
    camera.near = f.near;
    camera.far = f.far;
    camera.updateProjectionMatrix();
    controls.update();
    invalidate();
  }

  function frameMesh(animate: boolean) {
    if (!bounds) return;
    const to = frameCamera(bounds, camera.fov, camera.aspect, undefined, undefined, opts.viewDirection ? [...opts.viewDirection] : undefined);
    controls.minDistance = to.radius * 0.2;
    controls.maxDistance = to.radius * 12;
    if (animate) {
      animation = { from: { ...currentFraming(), start: performance.now() }, to };
      invalidate();
    } else {
      animation = null;
      applyFraming(to);
    }
  }

  function stepAnimation(now: number) {
    if (!animation) return;
    const { from, to } = animation;
    const t = Math.min(1, (now - from.start) / FOLLOW_MS);
    const e = easeOut(t);
    const mix = (a: readonly number[], b: readonly number[]) =>
      [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * e) as [number, number, number];
    applyFraming({
      target: mix(from.target, to.target),
      position: mix(from.position, to.position),
      radius: to.radius,
      near: Math.min(from.near, to.near),
      far: Math.max(from.far, to.far),
    });
    if (t >= 1) {
      animation = null;
      applyFraming(to);
    }
  }

  const corner = new Vector3();
  /** All bbox corners inside the view, and the piece not tiny in it. */
  function fitsView(b: Bounds): boolean {
    camera.updateMatrixWorld();
    let maxNdc = 0;
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]);
      corner.project(camera);
      if (corner.z > 1 || corner.z < -1) return false;
      maxNdc = Math.max(maxNdc, Math.abs(corner.x), Math.abs(corner.y));
    }
    return maxNdc <= 1 && maxNdc >= 0.15;
  }

  function render() {
    renderer.render(scene, camera);
    dirty = false;
  }

  function loop(now: number) {
    if (disposed) return;
    frame = requestAnimationFrame(loop);
    stepAnimation(now);
    const moved = controls.update();
    if (dirty || moved) render();
  }

  function resize() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width === 0 || height === 0) return;
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, maxPixelRatio));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    invalidate();
  }

  const observer =
    opts.autoResize !== false && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => resize()) : null;
  observer?.observe(canvas);
  // Moving the window to a screen with another pixel density changes no size: watch it.
  const stopPixelRatio = watchPixelRatio(() => resize());

  applyBackground();
  applyMaterials();
  resize();
  frame = requestAnimationFrame(loop);

  const raycaster = new Raycaster();
  const ndc = new Vector2();

  // --- Assembly details (eyes, embroidery): their own group, geometry and materials. ---
  const sphereGroup = new Group();
  scene.add(sphereGroup);
  const sphereGeometry = new SphereGeometry(1, 24, 16);
  const eyeMaterial = new MeshPhysicalMaterial({ color: 0x141414, roughness: 0.12, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05 });
  /** Yarn materials of the details by CSS colour; kept while the view lives. */
  const detailMaterials = new Map<string, MeshStandardMaterial>();
  /** Tube geometries of the threads now shown; replaced on every `setSpheres`. */
  let threadGeometries: BufferGeometry[] = [];
  let lastSpheres: readonly ViewSphere[] = [];
  /**
   * How far embroidery sits above the relaxed surface: on the stitch look the stitches stand
   * about 0.3 stitch widths proud of it, and thread lies on them, not under them.
   */
  let detailLift = 0;
  function liftOf(m: ViewMesh | null): number {
    return m?.body ? DETAIL_LIFT * (m.stitchWidthMm ?? 5) : 0;
  }
  function detailMaterial(s: ViewSphere): Material {
    if (s.kind === "eye") return eyeMaterial;
    const fallback = s.kind === "thread" ? THREAD_COLOR : s.kind === "patch" ? PATCH_COLOR : MARK_COLOR;
    const css = (s.color !== undefined ? style.colors?.[s.color] : undefined) ?? fallback;
    let m = detailMaterials.get(css);
    if (!m) {
      m = new MeshStandardMaterial({ color: new Color(css), roughness: 0.92, metalness: 0 });
      detailMaterials.set(css, m);
    }
    return m;
  }
  function setSpheres(spheres: readonly ViewSphere[]) {
    lastSpheres = spheres;
    sphereGroup.clear();
    for (const g of threadGeometries) g.dispose();
    threadGeometries = [];
    for (const s of spheres) {
      const material = detailMaterial(s);
      if (s.kind === "thread" && s.path && s.path.length >= 2) {
        const r = Math.max(0.1, s.radius);
        const n = new Vector3(...(s.normal ?? [0, 0, 1]));
        const points = s.path.map((p) => new Vector3(...p).addScaledVector(n, 0.5 * r + detailLift));
        const tube = new TubeGeometry(new CatmullRomCurve3(points), 8 * points.length, r, 10, false);
        threadGeometries.push(tube);
        const m = new Mesh(tube, material);
        m.castShadow = true;
        sphereGroup.add(m);
        // Round thread ends.
        for (const end of [points[0]!, points[points.length - 1]!]) {
          const cap = new Mesh(sphereGeometry, material);
          cap.position.copy(end);
          cap.scale.setScalar(r);
          sphereGroup.add(cap);
        }
        continue;
      }
      const m = new Mesh(sphereGeometry, material);
      if (s.kind === "patch" && s.right && s.up && s.normal) {
        // A flat oval: the unit sphere scaled into the surface's frame.
        const r = Math.max(0.1, s.radius);
        const basis = new Matrix4().makeBasis(new Vector3(...s.right), new Vector3(...s.up), new Vector3(...s.normal));
        m.quaternion.setFromRotationMatrix(basis);
        m.scale.set(r, 0.65 * r, Math.min(0.8, 0.15 * r));
        m.position.set(...s.center).addScaledVector(new Vector3(...s.normal), 0.2 + detailLift);
      } else {
        m.position.set(...s.center);
        if (s.kind === "mark" && s.normal) m.position.addScaledVector(new Vector3(...s.normal), detailLift);
        m.scale.setScalar(Math.max(0.1, s.radius));
      }
      m.castShadow = true;
      sphereGroup.add(m);
    }
    if (shadows) shadows.needsUpdate = true;
    invalidate();
  }
  function disposeSpheres() {
    sphereGroup.clear();
    sphereGeometry.dispose();
    for (const g of threadGeometries) g.dispose();
    eyeMaterial.dispose();
    for (const m of detailMaterials.values()) m.dispose();
  }

  return {
    setSpheres(spheres) {
      if (!disposed) setSpheres(spheres);
    },

    setMesh(next) {
      if (disposed) return;
      // Same geometry, new colours (a colour-only update of the model): recolour in place.
      if (mesh && next && geometry && next.positions === mesh.positions && next.indices === mesh.indices && next.nodeIndex === mesh.nodeIndex) {
        mesh = next;
        applyColors();
        return;
      }
      const hadMesh = mesh !== null;
      if (object) {
        scene.remove(object);
        object = null;
      }
      geometry?.dispose();
      geometry = null;
      if (bodyObject) {
        scene.remove(bodyObject);
        bodyObject.geometry.dispose();
        bodyObject = null;
      }
      mesh = next;
      bounds = null;
      if (next && next.positions.length > 0) {
        geometry = toBufferGeometry(next);
        bounds = meshBounds(next.positions);
        if (next.primitive === "points") {
          // With size attenuation Three scales by (buffer height / 2) / depth; dividing by
          // tan(fov / 2) makes `size` a true world size: a dot of 70 % of a stitch width.
          pointsMaterial.size = ((next.stitchWidthMm ?? 5) * 0.7) / Math.tan((camera.fov * Math.PI) / 360);
          object = new Points(geometry, pointsMaterial);
        } else {
          object = new Mesh(geometry, surfaceMaterial);
          object.castShadow = true;
        }
        scene.add(object);
        if (next.body && next.body.indices.length > 0) {
          const g = new BufferGeometry();
          g.setAttribute("position", new BufferAttribute(next.body.positions, 3));
          g.setAttribute("normal", new BufferAttribute(next.body.normals, 3));
          g.setIndex(new BufferAttribute(next.body.indices, 1));
          g.setAttribute("color", new BufferAttribute(new Float32Array(next.body.positions.length), 3));
          g.computeBoundingSphere();
          bodyObject = new Mesh(g, bodyMaterial);
          bodyObject.castShadow = true;
          scene.add(bodyObject);
        }
        applyColors();
        applyMaterials();
        // Frame the first mesh; later ones while following, or when the piece left the view
        // or shrank to a fraction of it (a different pattern was loaded).
        if (follow.shouldFrame(hadMesh, fitsView(bounds))) frameMesh(hadMesh);
      }
      rebuildStage();
      const lift = liftOf(next);
      if (lift !== detailLift) {
        detailLift = lift;
        if (lastSpheres.length > 0) setSpheres(lastSpheres);
      }
      invalidate();
    },

    setHighlight(rowIds) {
      if (disposed) return;
      highlightRowIds = rowIds;
      applyColors();
    },

    setStyle(patch) {
      if (disposed) return;
      const prev = style;
      style = { ...style, ...patch };
      if (prev.background !== style.background) applyBackground();
      const paletteChanged = JSON.stringify(prev.colors) !== JSON.stringify(style.colors);
      if (prev.yarn !== style.yarn || prev.highlight !== style.highlight || paletteChanged) applyColors();
      // Embroidery takes its thread colour from the palette.
      if (paletteChanged && lastSpheres.some((d) => d.color !== undefined)) setSpheres(lastSpheres);
      if (prev.dimmed !== style.dimmed) applyMaterials();
      if (prev.showGrid !== style.showGrid || prev.grid !== style.grid) rebuildGrid();
      invalidate();
    },

    resetView() {
      if (disposed) return;
      follow.reset();
      frameMesh(true);
    },

    resize,

    pick(clientX, clientY) {
      if (disposed || !object || !mesh) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      camera.updateMatrixWorld(); // also valid before the first frame was rendered
      object.updateMatrixWorld();
      raycaster.setFromCamera(ndc, camera);
      raycaster.params.Points = { threshold: (mesh.stitchWidthMm ?? 5) * 0.45 };
      const hits: Intersection[] = raycaster.intersectObject(object, false);
      let yarn: { pick: PickResult; distance: number } | null = null;
      for (const hit of hits) {
        const picked = pickFromHit(mesh, {
          point: hit.point,
          face: hit.face ?? null,
          ...(hit.index !== undefined ? { index: hit.index } : {}),
        });
        if (picked) {
          yarn = { pick: picked, distance: hit.distance };
          break;
        }
      }
      let body: { pick: PickResult; distance: number } | null = null;
      if (bodyObject) {
        bodyObject.updateMatrixWorld();
        const hit = raycaster.intersectObject(bodyObject, false)[0];
        const picked = hit ? pickFromBody(mesh, { point: hit.point, face: hit.face ?? null }) : null;
        if (hit && picked) body = { pick: picked, distance: hit.distance };
      }
      return choosePick(yarn, body);
    },

    snapshot(snap = {}) {
      if (disposed) return null;
      const { type = "image/png", quality } = snap;
      const size = snapshotSize(snap, { width: canvas.clientWidth, height: canvas.clientHeight });
      // The piece alone: the floor's shadow would be cropped in as part of it.
      const shown = { stage: stage.visible, grid: grid?.visible ?? false };
      stage.visible = false;
      if (grid) grid.visible = false;
      const restore = () => {
        stage.visible = shown.stage;
        if (grid) grid.visible = shown.grid;
        invalidate();
      };
      if (!size) {
        render(); // toDataURL needs the frame in the same task (no preserveDrawingBuffer).
        const url = canvas.toDataURL(type, quality);
        restore();
        return url;
      }
      // Render once at the requested pixel size, then restore the on-screen size.
      const ratio = renderer.getPixelRatio();
      const prev = renderer.getSize(new Vector2());
      const aspect = camera.aspect;
      renderer.setPixelRatio(1);
      renderer.setSize(size.width, size.height, false);
      camera.aspect = size.width / size.height;
      camera.updateProjectionMatrix();
      render();
      const url = canvas.toDataURL(type, quality);
      renderer.setPixelRatio(ratio);
      renderer.setSize(prev.x, prev.y, false);
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      restore();
      return url;
    },

    cameraState() {
      return {
        position: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
        following: follow.following,
      };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      stopPixelRatio();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      controls.dispose();
      if (object) scene.remove(object);
      geometry?.dispose();
      bodyObject?.geometry.dispose();
      bodyMaterial.dispose();
      floorGeometry.dispose();
      shadowMaterial.dispose();
      spotMaterial.dispose();
      spot.dispose();
      shadowLight.shadow.dispose();
      if (grid) {
        grid.geometry.dispose();
        (grid.material as Material).dispose();
      }
      surfaceMaterial.dispose();
      pointsMaterial.dispose();
      sprite.dispose();
      disposeSpheres();
      renderer.dispose();
      renderer.forceContextLoss();
      mesh = null;
      object = null;
      geometry = null;
    },
  };
}
