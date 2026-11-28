import { describe, it, expect } from "vitest";
import { placementAnchor, type Placement, type Vec3 } from "./assembly.js";
import {
  anchorOfNode,
  applyTransform,
  composeAssembly,
  isPatch,
  nodeAnchorAngles,
  rotate,
  transformMatrix4,
  type AssemblyDocument,
  type PartInstance,
} from "./assembly-scene.js";
import { isFabricNode, type StitchGraph } from "./graph.js";
import { buildModel, type Model } from "./model.js";
import type { Finish, Op, PartContent, Row, StitchCode } from "./schema.js";

const st = (code: StitchCode, count = 1): Op => ({ kind: "stitch", code, count });
const rep = (times: number, ops: Op[]): Op => ({ kind: "repeat", times, ops });
const row = (id: string, ops: Op[], t: number, type: "row" | "round" = "round"): Row => ({ id, type, ops, stitchCountTarget: t });
const part = (rows: Row[], finish?: Finish): PartContent => ({ schemaVersion: 2, rows, ...(finish ? { finish } : {}) });

/** A ball: four increase rounds, five even rounds of 24, decreased and gathered. */
const HEAD_CONTENT = part([
  row("r1", [st("MR"), st("SC", 6)], 6),
  row("r2", [st("INC", 6)], 12),
  row("r3", [rep(6, [st("SC"), st("INC")])], 18),
  row("r4", [rep(6, [st("SC", 2), st("INC")])], 24),
  ...["e1", "e2", "e3", "e4", "e5"].map((id) => row(id, [st("SC", 24)], 24)),
  row("d1", [rep(6, [st("SC", 2), st("DEC")])], 18),
  row("d2", [rep(6, [st("SC"), st("DEC")])], 12),
  row("d3", [st("DEC", 6)], 6),
]);
/** A body: open at the top (12 of 24), so a head sits on it. */
const BODY_CONTENT = part([
  row("b1", [st("MR"), st("SC", 6)], 6),
  row("b2", [st("INC", 6)], 12),
  row("b3", [rep(6, [st("SC"), st("INC")])], 18),
  row("b4", [rep(6, [st("SC", 2), st("INC")])], 24),
  ...["b5", "b6", "b7", "b8"].map((id) => row(id, [st("SC", 24)], 24)),
  row("b9", [rep(6, [st("SC", 2), st("DEC")])], 18),
  row("b10", [rep(6, [st("SC"), st("DEC")])], 12),
]);
/** An ear: a small tube, crocheted flat shut. */
const EAR_CONTENT = part(
  [row("o1", [st("MR"), st("SC", 6)], 6), row("o2", [rep(3, [st("SC"), st("INC")])], 9), ...["o3", "o4", "o5", "o6"].map((id) => row(id, [st("SC", 9)], 9))],
  "flat",
);
/** An arm: an open tube. */
const ARM_CONTENT = part([row("a1", [st("MR"), st("SC", 6)], 6), ...["a2", "a3", "a4", "a5"].map((id) => row(id, [st("SC", 6)], 6))], "open");

const HEAD = buildModel(HEAD_CONTENT);
const BODY = buildModel(BODY_CONTENT);
const EAR = buildModel(EAR_CONTENT);
const ARM = buildModel(ARM_CONTENT);
const SW = HEAD.graph.gauge.stitchWidthMm;

type V3 = [number, number, number];
const P = (g: StitchGraph, i: number): V3 => [g.positions[3 * i]!, g.positions[3 * i + 1]!, g.positions[3 * i + 2]!];
const fabric = (g: StitchGraph, rowId: string) => g.nodes.filter((n) => n.rowId === rowId && isFabricNode(n)).map((n) => n.id);
const centroid = (g: StitchGraph, ids: number[]): V3 => {
  const c: V3 = [0, 0, 0];
  for (const id of ids) for (let k = 0; k < 3; k++) c[k] = c[k]! + P(g, id)[k]! / ids.length;
  return c;
};
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: V3) => Math.hypot(...a);
const unit = (a: V3): V3 => {
  const l = len(a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const lastRowId = (g: StitchGraph) => g.rows[g.rows.length - 1]!.rowId;
const firstRowId = (g: StitchGraph) => g.rows.find((r) => fabric(g, r.rowId).length > 0)!.rowId;
/** World centre of a part instance's last row (where it is sewn on) and of its first row (tip). */
const base = (m: Model, inst: PartInstance) => applyTransform(inst.transform, centroid(m.graph, fabric(m.graph, lastRowId(m.graph))));
const tip = (m: Model, inst: PartInstance) => applyTransform(inst.transform, centroid(m.graph, fabric(m.graph, firstRowId(m.graph))));
/** Smallest distance from `p` to a node of the (transformed) part. */
const distanceTo = (m: Model, inst: PartInstance, p: V3) => {
  let best = Infinity;
  for (let i = 0; i < m.graph.nodes.length; i++) best = Math.min(best, len(sub(applyTransform(inst.transform, P(m.graph, i)), p)));
  return best;
};
/** Front (angle 0) of a round and the viewer's right, horizontal. */
const frame = (g: StitchGraph, rowId: string) => {
  const ids = fabric(g, rowId);
  const c = centroid(g, ids);
  const s = P(g, ids[0]!);
  const front = unit([c[0] - s[0], 0, c[2] - s[2]]);
  const right: V3 = [front[2], 0, -front[0]];
  return { c, front, right };
};
/** Mirror `p` across the plane through `c` with unit normal `m`. */
const mirror = (p: V3, c: V3, m: V3): V3 => {
  const d = 2 * dot(sub(p, c), m);
  return [p[0] - d * m[0], p[1] - d * m[1], p[2] - d * m[2]];
};

const placement = (p: Partial<Placement> & Pick<Placement, "id" | "target" | "row" | "angle">): Placement => ({ kind: "attach", ...p });
const find = (instances: PartInstance[], partIndex: number, copy = 0) => instances.find((i) => i.part === partIndex && i.copy === copy)!;

describe("composeAssembly: attaching", () => {
  // parts: 0 head (root), 1 ear ×2 at round 4, 30°
  const doc: AssemblyDocument = {
    parts: [
      { id: "head", quantity: 1 },
      { id: "ear", quantity: 2 },
    ],
    assembly: [placement({ id: "ears", part: "ear", target: "head", row: "r4", angle: 30 })],
  };
  const scene = composeAssembly(doc, [HEAD, EAR]);
  const head = find(scene.instances, 0);
  const ear0 = find(scene.instances, 1, 0);
  const ear1 = find(scene.instances, 1, 1);

  it("keeps the target in its own pose and draws both copies, the second mirrored", () => {
    expect(scene.findings).toEqual([]);
    expect(head.transform.rotation).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(head.transform.translation).toEqual([0, 0, 0]);
    expect(head.placed && ear0.placed && ear1.placed).toBe(true);
    expect([ear0.mirrored, ear1.mirrored]).toEqual([false, true]);
    expect(ear0.placement).toBe("ears");
    expect(ear1.placement).toBe("ears");
  });

  it("sews the ear's last row onto the surface at round 4, at 30°", () => {
    const anchor = placementAnchor(HEAD.graph, "r4", 30)!;
    const b = base(EAR, ear0);
    // On the surface (within a stitch of the head's stitches) and at the anchor, sunk a little.
    expect(distanceTo(HEAD, head, b)).toBeLessThan(1.2 * SW);
    expect(len(sub(b, anchor.point))).toBeLessThan(0.6 * SW);
    // At that latitude: between round 4 and the next.
    const y4 = centroid(HEAD.graph, fabric(HEAD.graph, "r4"))[1];
    const y5 = centroid(HEAD.graph, fabric(HEAD.graph, "e1"))[1];
    expect(b[1]).toBeGreaterThan(Math.min(y4, y5) - 0.5 * SW);
    expect(b[1]).toBeLessThan(Math.max(y4, y5) + 0.5 * SW);
    // On the right-hand front side.
    const { c, front, right } = frame(HEAD.graph, "r4");
    expect(dot(sub(b, c), front)).toBeGreaterThan(0);
    expect(dot(sub(b, c), right)).toBeGreaterThan(0);
  });

  it("points the ear outwards along the surface normal", () => {
    const anchor = placementAnchor(HEAD.graph, "r4", 30)!;
    const out = unit(sub(tip(EAR, ear0), base(EAR, ear0)));
    expect(dot(out, anchor.normal)).toBeGreaterThan(0.9);
    // The growth axis (+Y of the ear's pose) points into the head.
    expect(dot(rotate(ear0.transform.rotation, [0, 1, 0]), anchor.normal)).toBeLessThan(-0.99);
  });

  it("lays the flat seam along the round (horizontal tangent)", () => {
    const anchor = placementAnchor(HEAD.graph, "r4", 30)!;
    const ids = fabric(EAR.graph, lastRowId(EAR.graph));
    const c = centroid(EAR.graph, ids);
    const s = P(EAR.graph, ids[0]!);
    const seamLocal = unit([s[0] - c[0], 0, s[2] - c[2]]);
    const seam = rotate(ear0.transform.rotation, seamLocal);
    const tangent = unit([anchor.normal[2], 0, -anchor.normal[0]]);
    expect(Math.abs(dot(seam, tangent))).toBeGreaterThan(0.95);
    expect(Math.abs(seam[1])).toBeLessThan(0.1);
  });

  it("mirrors the second copy across the front plane", () => {
    const { c, right } = frame(HEAD.graph, "r4");
    for (const pick of [base, tip]) {
      const a = pick(EAR, ear0);
      const b = pick(EAR, ear1);
      expect(len(sub(mirror(a, c, right), b))).toBeLessThan(0.5 * SW);
    }
    // The whole ear, not just its axis: the mean of all stitches.
    const mean = (inst: PartInstance) => {
      const m: V3 = [0, 0, 0];
      const n = EAR.graph.nodes.length;
      for (let i = 0; i < n; i++) {
        const p = applyTransform(inst.transform, P(EAR.graph, i));
        for (let k = 0; k < 3; k++) m[k] = m[k]! + p[k]! / n;
      }
      return m;
    };
    expect(len(sub(mirror(mean(ear0), c, right), mean(ear1)))).toBeLessThan(0.5 * SW);
  });

  it("turns the whole scene to face +Z on request, keeping it rigid", () => {
    const turned = composeAssembly(doc, [HEAD, EAR], { faceFront: true });
    const h = find(turned.instances, 0);
    const front = rotate(h.transform.rotation, frame(HEAD.graph, "e1").front); // the widest round
    expect(front[2]).toBeCloseTo(1, 6);
    // Distances between the parts do not change.
    const d0 = len(sub(base(EAR, ear0), base(EAR, ear1)));
    const d1 = len(sub(base(EAR, find(turned.instances, 1, 0)), base(EAR, find(turned.instances, 1, 1))));
    expect(d1).toBeCloseTo(d0, 6);
  });

  it("is deterministic", () => {
    expect(JSON.stringify(composeAssembly(doc, [HEAD, EAR]))).toBe(JSON.stringify(scene));
  });
});

describe("composeAssembly: copies", () => {
  const parts = (q: number) => [
    { id: "head", quantity: 1 },
    { id: "ear", quantity: q },
  ];
  it("uses one placement per copy when there are several (no mirroring)", () => {
    const scene = composeAssembly(
      {
        parts: parts(2),
        assembly: [
          placement({ id: "left", part: "ear", target: "head", row: "e2", angle: -60 }),
          placement({ id: "right", part: "ear", target: "head", row: "e4", angle: 45 }),
        ],
      },
      [HEAD, EAR],
    );
    const [a, b] = [find(scene.instances, 1, 0), find(scene.instances, 1, 1)];
    expect([a.placement, b.placement, a.mirrored, b.mirrored]).toEqual(["left", "right", false, false]);
    const anchor = placementAnchor(HEAD.graph, "e4", 45)!;
    expect(len(sub(base(EAR, b), anchor.point))).toBeLessThan(0.6 * SW);
  });

  it("draws no further copies than placed ones, and reports placements beyond the quantity", () => {
    const three = composeAssembly(
      { parts: parts(3), assembly: [placement({ id: "x", part: "ear", target: "head", row: "e2", angle: 90 })] },
      [HEAD, EAR],
    );
    expect(three.instances.filter((i) => i.part === 1).map((i) => i.copy)).toEqual([0, 1]);
    const one = composeAssembly(
      {
        parts: parts(1),
        assembly: [
          placement({ id: "x", part: "ear", target: "head", row: "e2", angle: 90 }),
          placement({ id: "y", part: "ear", target: "head", row: "e2", angle: -90 }),
        ],
      },
      [HEAD, EAR],
    );
    expect(one.instances.filter((i) => i.part === 1)).toHaveLength(1);
    expect(one.findings.map((f) => [f.code, f.placementId])).toEqual([["EXTRA_PLACEMENT", "y"]]);
  });
});

describe("composeAssembly: chains", () => {
  // 0 body (root), 1 head on the body's top, 2 ears ×2 on the head, 3 arms ×2 on the body.
  const doc: AssemblyDocument = {
    parts: [
      { id: "body", quantity: 1 },
      { id: "head", quantity: 1 },
      { id: "ear", quantity: 2 },
      { id: "arm", quantity: 2 },
    ],
    assembly: [
      placement({ id: "ears", part: "ear", target: "head", row: "r4", angle: 30 }),
      placement({ id: "head", part: "head", target: "body", row: "b10", angle: 0 }),
      placement({ id: "arms", part: "arm", target: "body", row: "b6", angle: 90 }),
    ],
  };
  const scene = composeAssembly(doc, [BODY, HEAD, EAR, ARM]);
  const body = find(scene.instances, 0);
  const head = find(scene.instances, 1);

  it("keeps the body as the root and puts the head centred on its open top", () => {
    expect(scene.findings).toEqual([]);
    expect(body.transform.translation).toEqual([0, 0, 0]);
    expect(scene.instances.every((i) => i.placed)).toBe(true);
    const top = centroid(BODY.graph, fabric(BODY.graph, "b10"));
    expect(len(sub(base(HEAD, head), top))).toBeLessThan(1e-6);
    // The head sticks up, its first round on top.
    expect(unit(sub(tip(HEAD, head), base(HEAD, head)))[1]).toBeGreaterThan(0.99);
  });

  it("turns the head's front to the body's front", () => {
    const bodyFront = frame(BODY.graph, "b10").front;
    // The head's last round has only 6 stitches: its front is the one of the nearest round
    // with 12 or more (d2), not that small round's own start.
    const headFront = rotate(head.transform.rotation, frame(HEAD.graph, "d2").front);
    expect(dot(headFront, bodyFront)).toBeGreaterThan(0.99);
  });

  it("attaches the ears to the head where the head is now", () => {
    for (const copy of [0, 1]) {
      const ear = find(scene.instances, 2, copy);
      const angle = copy === 0 ? 30 : -30;
      const anchor = placementAnchor(HEAD.graph, "r4", angle)!;
      const expected = applyTransform(head.transform, anchor.point);
      expect(len(sub(base(EAR, ear), expected))).toBeLessThan(0.6 * SW);
      expect(distanceTo(HEAD, head, base(EAR, ear))).toBeLessThan(1.2 * SW);
      const normal = rotate(head.transform.rotation, anchor.normal);
      expect(dot(unit(sub(tip(EAR, ear), base(EAR, ear))), normal)).toBeGreaterThan(0.9);
    }
  });

  it("puts the arms on both sides of the body, front to front", () => {
    const { c, front, right } = frame(BODY.graph, "b6");
    const arm0 = find(scene.instances, 3, 0);
    const arm1 = find(scene.instances, 3, 1);
    expect(dot(unit(sub(tip(ARM, arm0), base(ARM, arm0))), right)).toBeGreaterThan(0.9);
    expect(dot(unit(sub(tip(ARM, arm1), base(ARM, arm1))), right)).toBeLessThan(-0.9);
    expect(len(sub(mirror(tip(ARM, arm0), c, right), tip(ARM, arm1)))).toBeLessThan(0.5 * SW);
    const armFront = rotate(arm0.transform.rotation, frame(ARM.graph, "a5").front);
    expect(dot(armFront, front)).toBeGreaterThan(0.9);
  });
});

describe("composeAssembly: eyes and embroidery", () => {
  const doc: AssemblyDocument = {
    parts: [{ id: "head", quantity: 1 }],
    assembly: [
      { id: "eyes", kind: "eyes", target: "head", row: "e3", angle: 0, spacing: 6, size: 12 },
      { id: "nose", kind: "embroidery", target: "head", row: "e2", angle: 0, size: 4 },
      { id: "one", kind: "eyes", target: "head", row: "e3", angle: 90 },
    ],
  };
  const scene = composeAssembly(doc, [HEAD]);
  const pair = scene.eyes.filter((e) => e.placement === "eyes");

  it("sets two eyes symmetric about the front plane, spacing stitches apart", () => {
    expect(pair).toHaveLength(2);
    const { c, front, right } = frame(HEAD.graph, "e3");
    expect(len(sub(mirror(pair[0]!.position, c, right), pair[1]!.position))).toBeLessThan(0.3 * SW);
    for (const eye of pair) {
      expect(dot(sub(eye.position, c), front)).toBeGreaterThan(0);
      expect(eye.diameter).toBe(12);
      expect(Math.hypot(...eye.normal)).toBeCloseTo(1, 9);
    }
    // 6 stitches apart along the round (the chord is a little shorter than the arc).
    const apart = len(sub(pair[0]!.position, pair[1]!.position));
    expect(apart).toBeGreaterThan(4.5 * SW);
    expect(apart).toBeLessThan(6.5 * SW);
    // The left eye (negative angle) is on the viewer's left.
    expect(dot(sub(pair[0]!.position, c), right)).toBeLessThan(0);
  });

  it("puts the eye's centre on the surface (half of it sunk in)", () => {
    for (const eye of pair) {
      const head = find(scene.instances, 0);
      expect(distanceTo(HEAD, head, eye.position)).toBeLessThan(1.2 * SW);
    }
  });

  it("sets a single eye without spacing, default 10 mm, and a mark for embroidery", () => {
    const single = scene.eyes.filter((e) => e.placement === "one");
    expect(single).toHaveLength(1);
    expect(single[0]!.diameter).toBe(10);
    expect(scene.marks).toHaveLength(1);
    expect(scene.marks[0]!.size).toBe(4);
  });
});

describe("composeAssembly: embroidery shapes", () => {
  const doc: AssemblyDocument = {
    parts: [{ id: "head", quantity: 1 }],
    assembly: [
      { id: "mouth", kind: "embroidery", target: "head", row: "e2", angle: 0, size: 4 * SW, shape: "smile", color: "black" },
      { id: "brow", kind: "embroidery", target: "head", row: "e3", angle: 0, size: 3 * SW, shape: "line" },
      { id: "cheek", kind: "embroidery", target: "head", row: "e2", angle: 60, size: 2 * SW, shape: "oval" },
      { id: "nose", kind: "embroidery", target: "head", row: "e2", angle: 0 },
    ],
  };
  const scene = composeAssembly(doc, [HEAD]);
  const mark = (id: string) => scene.marks.find((m) => m.placement === id)!;
  const head = find(scene.instances, 0);

  it("keeps shape and colour, dot without a shape", () => {
    expect(mark("mouth")).toMatchObject({ shape: "smile", color: "black", size: 4 * SW });
    expect(mark("nose").shape).toBe("dot");
    expect(mark("nose").color).toBeUndefined();
    expect(mark("nose").path).toBeUndefined();
    expect(mark("cheek").path).toBeUndefined();
  });

  it("gives every mark an orthonormal frame: right along the round, up towards the next rows", () => {
    const { right } = frame(HEAD.graph, "e2");
    for (const m of scene.marks) {
      expect(len(m.right)).toBeCloseTo(1, 6);
      expect(len(m.up)).toBeCloseTo(1, 6);
      expect(Math.abs(dot(m.right, m.normal))).toBeLessThan(1e-6);
      expect(Math.abs(dot(m.up, m.normal))).toBeLessThan(1e-6);
    }
    // At the front, "right" is the viewer's right and "up" the direction the rounds grow.
    expect(dot(mark("mouth").right, right)).toBeGreaterThan(0.9);
    expect(mark("mouth").up[1]).toBeGreaterThan(0);
  });

  it("lays a line across the round, size long, on the surface", () => {
    const path = mark("brow").path!;
    expect(path.length).toBeGreaterThan(5);
    const first = path[0]!;
    const last = path[path.length - 1]!;
    const m = mark("brow");
    // Ends to the left and right of the centre, the chord a little shorter than the arc.
    expect(dot(sub(first, m.position), m.right)).toBeLessThan(0);
    expect(dot(sub(last, m.position), m.right)).toBeGreaterThan(0);
    const chord = len(sub(last, first));
    expect(chord).toBeGreaterThan(2.5 * SW);
    expect(chord).toBeLessThan(3.05 * SW);
    // Straight across: no point leaves the row by more than a sliver.
    for (const p of path) expect(Math.abs(dot(sub(p, m.position), m.up))).toBeLessThan(0.15 * SW);
    for (const p of path) expect(distanceTo(HEAD, head, p)).toBeLessThan(1.2 * SW);
  });

  it("hangs a smile's middle below its ends, symmetric", () => {
    const m = mark("mouth");
    const path = m.path!;
    const mid = path[(path.length - 1) / 2]!;
    const h = (p: Vec3) => dot(sub(p, m.position), m.up);
    const x = (p: Vec3) => dot(sub(p, m.position), m.right);
    // The round curves away from the frame's plane a little: within 5 % of the set depth.
    expect(h(path[0]!) - h(mid)).toBeGreaterThan(0.95 * 0.28 * 4 * SW);
    expect(h(path[0]!) - h(mid)).toBeLessThan(1.05 * 0.28 * 4 * SW);
    expect(h(path[0]!)).toBeCloseTo(h(path[path.length - 1]!), 0);
    expect(x(path[0]!)).toBeCloseTo(-x(path[path.length - 1]!), 0);
    // Centred on the anchor: half the depth above, half below.
    expect(h(path[0]!)).toBeGreaterThan(0);
    expect(h(mid)).toBeLessThan(0);
    for (const p of path) expect(distanceTo(HEAD, head, p)).toBeLessThan(1.5 * SW);
  });
});

describe("composeAssembly: embroidery on a disc sewn flat", () => {
  // A flat disc (a yolk, a face patch) sewn onto the front of the ball, a smile and two eyes
  // on it: the smile must not frown, whichever way the disc's rounds run.
  const DISC = buildModel(
    part(
      [
        row("s1", [st("MR"), st("SC", 6)], 6),
        row("s2", [st("INC", 6)], 12),
        row("s3", [rep(6, [st("SC"), st("INC")])], 18),
        row("s4", [rep(6, [st("SC", 2), st("INC")])], 24),
      ],
      "open",
    ),
  );
  const doc: AssemblyDocument = {
    parts: [
      { id: "head", quantity: 1 },
      { id: "disc", quantity: 1 },
    ],
    assembly: [
      { id: "on", kind: "attach", part: "disc", target: "head", row: "e3", angle: 0 },
      { id: "top", kind: "embroidery", target: "disc", row: "s3", angle: 180, size: 2 * SW, shape: "smile" },
      { id: "bottom", kind: "embroidery", target: "disc", row: "s3", angle: 0, size: 2 * SW, shape: "smile" },
      { id: "cheek", kind: "embroidery", target: "disc", row: "s3", angle: 90, size: 2 * SW, shape: "oval" },
    ],
  };
  const scene = composeAssembly(doc, [HEAD, DISC], { faceFront: true });

  it("keeps every frame upright and right-handed", () => {
    for (const m of scene.marks) {
      expect(m.up[1]).toBeGreaterThan(-0.2);
      const c: V3 = [
        m.right[1] * m.up[2] - m.right[2] * m.up[1],
        m.right[2] * m.up[0] - m.right[0] * m.up[2],
        m.right[0] * m.up[1] - m.right[1] * m.up[0],
      ];
      expect(dot(c, m.normal)).toBeGreaterThan(0.99);
    }
  });

  it("hangs both smiles' middles below their ends in the scene", () => {
    for (const id of ["top", "bottom"]) {
      const path = scene.marks.find((m) => m.placement === id)!.path!;
      const mid = path[(path.length - 1) / 2]!;
      expect(path[0]![1] - mid[1]).toBeGreaterThan(0.2 * 0.28 * 2 * SW);
      expect(path[path.length - 1]![1] - mid[1]).toBeGreaterThan(0.2 * 0.28 * 2 * SW);
    }
  });
});

describe("composeAssembly: patches lie on the surface", () => {
  const DISC = buildModel(
    part(
      [
        row("s1", [st("MR"), st("SC", 6)], 6),
        row("s2", [st("INC", 6)], 12),
        row("s3", [rep(6, [st("SC"), st("INC")])], 18),
        row("s4", [rep(6, [st("SC", 2), st("INC")])], 24),
      ],
      "open",
    ),
  );
  const doc: AssemblyDocument = {
    parts: [
      { id: "head", quantity: 1 },
      { id: "disc", quantity: 1 },
      { id: "arm", quantity: 1 },
    ],
    assembly: [
      { id: "on", kind: "attach", part: "disc", target: "head", row: "e3", angle: 0 },
      { id: "arm-on", kind: "attach", part: "arm", target: "head", row: "e3", angle: 90 },
      { id: "top", kind: "embroidery", target: "disc", row: "s3", angle: 0 },
      { id: "right", kind: "embroidery", target: "disc", row: "s3", angle: 90 },
      { id: "bottom", kind: "embroidery", target: "disc", row: "s3", angle: 180 },
    ],
  };
  const scene = composeAssembly(doc, [HEAD, DISC, ARM], { faceFront: true });
  const head = find(scene.instances, 0);
  const disc = find(scene.instances, 1);
  const arm = find(scene.instances, 2);
  const drawn = (inst: PartInstance, m: Model, i: number): V3 => {
    const p = applyTransform(inst.transform, P(m.graph, i)) as V3;
    return inst.drape ? [p[0] + inst.drape[3 * i]!, p[1] + inst.drape[3 * i + 1]!, p[2] + inst.drape[3 * i + 2]!] : p;
  };
  const headPoints = HEAD.graph.nodes.filter(isFabricNode).map((n) => drawn(head, HEAD, n.id));
  const gapToHead = (p: V3) => Math.min(...headPoints.map((q) => len(sub(p, q))));

  it("tells patches from other pieces", () => {
    expect(isPatch(DISC)).toBe(true);
    expect(isPatch(ARM)).toBe(false);
    expect(isPatch(HEAD)).toBe(false);
    expect(isPatch(EAR)).toBe(false);
  });

  it("drapes only the patch", () => {
    expect(disc.drape).toBeInstanceOf(Float32Array);
    expect(disc.drape!.length).toBe(3 * DISC.graph.nodes.length);
    expect(arm.drape).toBeUndefined();
    expect(head.drape).toBeUndefined();
  });

  it("lays every stitch of the patch close onto the ball, the rim included", () => {
    const stitches = DISC.graph.nodes.filter(isFabricNode).map((n) => n.id);
    const rim = fabric(DISC.graph, "s4");
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    // Without the drape the flat disc's rim stands off the curved ball.
    const stiff = { ...disc, drape: undefined } as PartInstance;
    const before = rim.map((i) => gapToHead(drawn(stiff, DISC, i)));
    const after = stitches.map((i) => gapToHead(drawn(disc, DISC, i)));
    const rimAfter = rim.map((i) => gapToHead(drawn(disc, DISC, i)));
    expect(mean(rimAfter)).toBeLessThan(0.6 * mean(before));
    // The ball's stitches lie about a stitch apart: the nearest one is never much further.
    expect(Math.max(...after)).toBeLessThan(1.2 * SW);
    expect(Math.min(...after)).toBeGreaterThan(0.1 * SW);
  });

  it("turns the patch's angle 0 up and 90 to the viewer's right, details on the drape", () => {
    const mark = (id: string) => scene.marks.find((m) => m.placement === id)!;
    expect(mark("top").position[1]).toBeGreaterThan(mark("bottom").position[1] + 2 * SW);
    // The scene faces +Z: the viewer's right is +X.
    expect(mark("right").position[0]).toBeGreaterThan(mark("top").position[0] + SW);
    for (const id of ["top", "right", "bottom"]) expect(gapToHead(mark(id).position as V3)).toBeLessThan(1.2 * SW);
  });
  it("reads the clock by the real up on a part that hangs upside down (a head worked from the top)", () => {
    // The head sits on the body's open top: its growth axis points down into the body.
    const upsideDown = composeAssembly(
      {
        parts: [{ id: "body", quantity: 1 }, { id: "head", quantity: 1 }, { id: "disc", quantity: 1 }],
        assembly: [
          { id: "head-on", kind: "attach", part: "head", target: "body", row: "b10", angle: 0 },
          { id: "on", kind: "attach", part: "disc", target: "head", row: "e3", angle: 0 },
          { id: "top", kind: "embroidery", target: "disc", row: "s3", angle: 0 },
          { id: "right", kind: "embroidery", target: "disc", row: "s3", angle: 90 },
          { id: "bottom", kind: "embroidery", target: "disc", row: "s3", angle: 180 },
        ],
      },
      [BODY, HEAD, DISC],
      { faceFront: true },
    );
    const h = find(upsideDown.instances, 1);
    expect(rotate(h.transform.rotation, [0, 1, 0])[1]).toBeLessThan(-0.9);
    const mark = (id: string) => upsideDown.marks.find((m) => m.placement === id)!;
    expect(mark("top").position[1]).toBeGreaterThan(mark("bottom").position[1] + 2 * SW);
    expect(mark("right").position[0]).toBeGreaterThan(mark("top").position[0] + SW);
  });

  it("lays a patch nearly as wide as the ball onto its near side, not into it (a beard)", () => {
    // A disc of 36: its reach is about the ball's diameter, so the ball's far wall lies
    // within it too. The patch still rests on the near wall, outside the ball.
    const BIG = buildModel(
      part(
        [
          row("s1", [st("MR"), st("SC", 6)], 6),
          row("s2", [st("INC", 6)], 12),
          ...[2, 3, 4, 5].map((k) => row(`s${k + 1}`, [rep(6, [st("SC", k - 1), st("INC")])], 6 * (k + 1))),
        ],
        "open",
      ),
    );
    expect(isPatch(BIG)).toBe(true);
    const s = composeAssembly(
      { parts: [{ id: "head", quantity: 1 }, { id: "disc", quantity: 1 }], assembly: [{ id: "on", kind: "attach", part: "disc", target: "head", row: "e3", angle: 0 }] },
      [HEAD, BIG],
    );
    const h = find(s.instances, 0);
    const d = find(s.instances, 1);
    const pts = HEAD.graph.nodes.filter(isFabricNode).map((n) => drawn(h, HEAD, n.id));
    const centre = pts.reduce((a, p) => add3(a, p), [0, 0, 0] as V3).map((v) => v / pts.length) as V3;
    // How far a stitch lies outside the ball: its gap to the nearest ball stitch, negative
    // when it lies on the inner side of it (seen from the ball's centre).
    const outside = (p: V3) => {
      let best = Infinity;
      let near: V3 = pts[0]!;
      for (const q of pts) if (len(sub(p, q)) < best) [best, near] = [len(sub(p, q)), q];
      const o = sub(near, centre);
      const v = sub(p, near);
      return Math.sign(o[0] * v[0] + o[1] * v[1] + o[2] * v[2]) * best;
    };
    // Its middle rests on the ball like a small patch does (within a stitch's depth), instead of
    // sinking halfway to the ball's far wall.
    for (const r of ["s1", "s2", "s3"]) for (const i of fabric(BIG.graph, r)) expect(outside(drawn(d, BIG, i))).toBeGreaterThan(-0.7 * SW);
  });
});

describe("composeAssembly: findings", () => {
  it("reports cycles and sets the parts beside the scene", () => {
    const scene = composeAssembly(
      {
        parts: [
          { id: "body", quantity: 1 },
          { id: "a", quantity: 1 },
          { id: "b", quantity: 1 },
        ],
        assembly: [
          placement({ id: "a-on-b", part: "a", target: "b", row: "o3", angle: 0 }),
          placement({ id: "b-on-a", part: "b", target: "a", row: "o3", angle: 0 }),
        ],
      },
      [BODY, EAR, EAR],
    );
    expect(scene.findings.map((f) => f.code).sort()).toEqual(["CYCLE", "CYCLE"]);
    expect(scene.findings.map((f) => f.placementId).sort()).toEqual(["a-on-b", "b-on-a"]);
    const [body, a, b] = [find(scene.instances, 0), find(scene.instances, 1), find(scene.instances, 2)];
    expect(body.placed).toBe(true);
    expect([a.placed, b.placed]).toEqual([false, false]);
    // Beside the body, to its right, not overlapping it.
    let maxX = -Infinity;
    for (let i = 0; i < BODY.graph.nodes.length; i++) maxX = Math.max(maxX, P(BODY.graph, i)[0]);
    for (const inst of [a, b]) {
      for (let i = 0; i < EAR.graph.nodes.length; i++) {
        expect(applyTransform(inst.transform, P(EAR.graph, i))[0]).toBeGreaterThan(maxX);
      }
    }
  });

  it("reports missing references and keeps every part in the scene", () => {
    const scene = composeAssembly(
      {
        parts: [
          { id: "head", quantity: 1 },
          { id: "ear", quantity: 1 },
          { quantity: 1 },
        ],
        assembly: [
          placement({ id: "t", part: "ear", target: "nobody", row: "r4", angle: 0 }),
          placement({ id: "r", part: "ear", target: "head", row: "zz", angle: 0 }),
          placement({ id: "p", part: "nobody", target: "head", row: "r4", angle: 0 }),
          { id: "m", kind: "attach", target: "head", row: "r4", angle: 0 },
          placement({ id: "s", part: "head", target: "head", row: "r4", angle: 0 }),
        ],
      },
      [HEAD, EAR, null],
    );
    expect(scene.findings.map((f) => [f.placementId, f.code])).toEqual([
      ["t", "UNKNOWN_TARGET"],
      ["r", "UNKNOWN_ROW"],
      ["p", "UNKNOWN_PART"],
      ["m", "MISSING_PART"],
      ["s", "SELF_ATTACH"],
    ]);
    // Head and ear are drawn; the part without a model is not.
    expect(scene.instances.map((i) => [i.part, i.placed])).toEqual([
      [0, true],
      [1, false],
    ]);
  });

  it("reports a placement on a part without a model", () => {
    const scene = composeAssembly(
      { parts: [{ id: "head", quantity: 1 }, { id: "ear", quantity: 1 }], assembly: [placement({ id: "x", part: "ear", target: "head", row: "r4", angle: 0 })] },
      [HEAD, null],
    );
    expect(scene.findings.map((f) => f.code)).toEqual(["NO_MODEL"]);
  });
});

describe("transformMatrix4", () => {
  it("is the column-major form of the transform", () => {
    const scene = composeAssembly(
      { parts: [{ id: "head", quantity: 1 }, { id: "ear", quantity: 1 }], assembly: [placement({ id: "x", part: "ear", target: "head", row: "e3", angle: 50 })] },
      [HEAD, EAR],
    );
    const t = find(scene.instances, 1).transform;
    const m = transformMatrix4(t);
    const p: V3 = [1.5, -2, 3];
    const q = [0, 1, 2].map((r) => m[r]! * p[0] + m[4 + r]! * p[1] + m[8 + r]! * p[2] + m[12 + r]!);
    const expected = applyTransform(t, p);
    for (let k = 0; k < 3; k++) expect(q[k]).toBeCloseTo(expected[k]!, 9);
  });
});

describe("anchorOfNode", () => {
  it("finds the row and angle of a stitch, so that placementAnchor lands on it", () => {
    const g = HEAD.graph;
    const { c } = frame(g, "e3");
    for (const id of fabric(g, "e3")) {
      const a = anchorOfNode(g, id)!;
      expect(a.rowId).toBe("e3");
      expect(a.angleDeg).toBeGreaterThan(-180);
      expect(a.angleDeg).toBeLessThanOrEqual(180);
      const point = placementAnchor(g, a.rowId, a.angleDeg)!.point;
      const want = unit([P(g, id)[0] - c[0], 0, P(g, id)[2] - c[2]]);
      const got = unit([point[0] - c[0], 0, point[2] - c[2]]);
      expect(dot(want, got)).toBeGreaterThan(0.995);
    }
  });

  it("puts the round's first stitch at the back (180°) and the stitch opposite at the front", () => {
    const ids = fabric(HEAD.graph, "e3");
    expect(Math.abs(anchorOfNode(HEAD.graph, ids[0]!)!.angleDeg)).toBeGreaterThan(170);
    expect(Math.abs(anchorOfNode(HEAD.graph, ids[12]!)!.angleDeg)).toBeLessThan(15);
  });

  it("runs along a flat row from −180 (left) to 180 (right)", () => {
    const flat = buildModel(
      part([row("c", [st("CH", 10)], 0, "row"), row("f1", [st("CH"), st("SC", 10)], 10, "row"), row("f2", [st("CH"), st("SC", 10)], 10, "row")]),
    ).graph;
    const ids = fabric(flat, "f2");
    const angles = ids.map((id) => anchorOfNode(flat, id)!.angleDeg);
    expect(Math.min(...angles)).toBeCloseTo(-180, 6);
    expect(Math.max(...angles)).toBeCloseTo(180, 6);
  });

  it("gives the ring's position to the magic ring node and null for unknown nodes", () => {
    const mr = HEAD.graph.nodes.find((n) => n.code === "MR")!;
    expect(anchorOfNode(HEAD.graph, mr.id)!.rowId).toBe("r1");
    expect(anchorOfNode(HEAD.graph, 99_999)).toBeNull();
  });

  it("matches nodeAnchorAngles for every node", () => {
    const angles = nodeAnchorAngles(HEAD.graph);
    for (let id = 0; id < HEAD.graph.nodes.length; id++) {
      expect(angles[id]).toBeCloseTo(anchorOfNode(HEAD.graph, id)!.angleDeg, 3);
    }
  });
});

describe("composeAssembly: review fixes", () => {
  // A body with a flat base (6 → 36), legs (open, 18 stitches at the end) on rounds 1 and 2.
  const FLAT_BODY = buildModel(
    part(
      [
        row("f1", [st("MR"), st("SC", 6)], 6),
        row("f2", [st("INC", 6)], 12),
        row("f3", [rep(6, [st("SC"), st("INC")])], 18),
        row("f4", [rep(6, [st("SC", 2), st("INC")])], 24),
        row("f5", [rep(6, [st("SC", 3), st("INC")])], 30),
        row("f6", [rep(6, [st("SC", 4), st("INC")])], 36),
        ...["w1", "w2", "w3", "w4"].map((id) => row(id, [st("SC", 36)], 36)),
      ],
      "open",
    ),
  );
  const LEG = buildModel(
    part([row("l1", [st("MR"), st("SC", 6)], 6), row("l2", [st("INC", 6)], 12), row("l3", [rep(6, [st("SC"), st("INC")])], 18), ...["l4", "l5", "l6"].map((id) => row(id, [st("SC", 18)], 18))], "open"),
  );
  const yarn = FLAT_BODY.graph.gauge.yarnDiameterMm;

  it("sinks a part on a flat bottom by at most about a yarn diameter", () => {
    for (const rowId of ["f1", "f2"]) {
      const scene = composeAssembly(
        { parts: [{ id: "body", quantity: 1 }, { id: "leg", quantity: 2 }], assembly: [placement({ id: "legs", part: "leg", target: "body", row: rowId, angle: 40 })] },
        [FLAT_BODY, LEG],
      );
      for (const copy of [0, 1]) {
        const inst = find(scene.instances, 1, copy);
        const anchor = placementAnchor(FLAT_BODY.graph, rowId, copy === 0 ? 40 : -40)!;
        expect(len(sub(base(LEG, inst), anchor.point))).toBeLessThanOrEqual(1.05 * yarn);
      }
    }
  });

  it("still sinks on the curved side of a ball (the rim closes up)", () => {
    const scene = composeAssembly(
      { parts: [{ id: "head", quantity: 1 }, { id: "leg", quantity: 1 }], assembly: [placement({ id: "x", part: "leg", target: "head", row: "e3", angle: 90 })] },
      [HEAD, LEG],
    );
    const anchor = placementAnchor(HEAD.graph, "e3", 90)!;
    expect(len(sub(base(LEG, find(scene.instances, 1)), anchor.point))).toBeGreaterThan(0.3 * yarn);
  });

  it("faces the viewer with the eyes when there are eyes, else with the widest round", () => {
    const eyesAt = 70;
    const scene = composeAssembly(
      { parts: [{ id: "head", quantity: 1 }], assembly: [{ id: "eyes", kind: "eyes", target: "head", row: "e3", angle: eyesAt, spacing: 4 }] },
      [HEAD],
      { faceFront: true },
    );
    const mid = scale3(add3(scene.eyes[0]!.position, scene.eyes[1]!.position), 0.5);
    const h = unit([mid[0], 0, mid[2]]);
    expect(h[2]).toBeGreaterThan(0.95);
    const plain = composeAssembly({ parts: [{ id: "head", quantity: 1 }] }, [HEAD], { faceFront: true });
    const front = rotate(find(plain.instances, 0).transform.rotation, frame(HEAD.graph, "e1").front);
    expect(front[2]).toBeGreaterThan(0.99);
  });

  it("warns when a mirrored pair would land on itself", () => {
    const at = (angle: number, rowId = "e2") =>
      composeAssembly(
        { parts: [{ id: "body", quantity: 1 }, { id: "ear", quantity: 2 }], assembly: [placement({ id: "p", part: "ear", target: "body", row: rowId, angle })] },
        [BODY, EAR],
      ).findings.map((f) => f.code);
    expect(at(0, "b6")).toEqual(["MIRROR_OVERLAP"]);
    expect(at(180, "b6")).toEqual(["MIRROR_OVERLAP"]);
    expect(at(-180, "b6")).toEqual(["MIRROR_OVERLAP"]);
    expect(at(30, "b10")).toEqual(["MIRROR_OVERLAP"]); // centred on the open top
    expect(at(30, "b6")).toEqual([]);
  });
});

const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
describe("composeAssembly: the front of a part", () => {
  it("turns a part sewn onto a small closing round by the target's real front, not by that round's start", () => {
    // A ball sewn onto the gathered top of another ball: both end in a round of only 6
    // stitches, whose first stitch is a poor guide to where the front is.
    const scene = composeAssembly(
      { parts: [{ id: "body", quantity: 1 }, { id: "head", quantity: 1 }], assembly: [placement({ id: "x", part: "head", target: "body", row: "d3", angle: 0 })] },
      [HEAD, HEAD],
    );
    const bodyFront = rotate(find(scene.instances, 0).transform.rotation, frame(HEAD.graph, "e3").front);
    const headFront = rotate(find(scene.instances, 1).transform.rotation, frame(HEAD.graph, "e3").front);
    const h = unit([headFront[0], 0, headFront[2]]);
    expect(dot(h, unit([bodyFront[0], 0, bodyFront[2]]))).toBeGreaterThan(Math.cos((5 * Math.PI) / 180));
  });

  it("faces the viewer with the middle of all eyes, also when each eye is a placement of its own", () => {
    const scene = composeAssembly(
      {
        parts: [{ id: "head", quantity: 1 }],
        assembly: [
          { id: "left", kind: "eyes", target: "head", row: "e3", angle: -50 },
          { id: "right", kind: "eyes", target: "head", row: "e3", angle: 50 },
        ],
      },
      [HEAD],
      { faceFront: true },
    );
    const mid = scale3(add3(scene.eyes[0]!.position, scene.eyes[1]!.position), 0.5);
    expect(unit([mid[0], 0, mid[2]])[2]).toBeGreaterThan(0.99);
  });
});
