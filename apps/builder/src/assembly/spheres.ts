/** Eyes and embroidery of an assembled scene as details for the model view (no Three.js). */

import type { ViewSphere } from "../three/modelView.js";
import type { CombinedScene } from "./combine.js";

/** Thread radius of an embroidered line or mouth of `size` mm: thicker for larger details. */
export function threadRadius(size: number): number {
  return Math.min(2.2, Math.max(1, 0.07 * size));
}

/**
 * Eyes: a sphere of their diameter centred on the surface (half sunk in). Embroidery by its
 * shape: a spot is a sphere mostly sunk in (a low bump), a line or mouth a thread along its
 * path, an oval a flat patch on the fabric. Embroidery keeps its palette colour id.
 */
export function sceneSpheres(combined: Pick<CombinedScene, "eyes" | "marks"> | null): ViewSphere[] {
  if (!combined) return [];
  const eyes = combined.eyes.map((e): ViewSphere => ({ center: e.position, radius: e.diameter / 2, kind: "eye" }));
  const marks = combined.marks.map((m): ViewSphere => {
    const color = m.color !== undefined ? { color: m.color } : {};
    if ((m.shape === "line" || m.shape === "smile") && m.path) {
      return { center: m.position, radius: threadRadius(m.size), kind: "thread", path: m.path, normal: m.normal, ...color };
    }
    if (m.shape === "oval") {
      return { center: m.position, radius: m.size / 2, kind: "patch", normal: m.normal, right: m.right, up: m.up, ...color };
    }
    const r = m.size / 2;
    const c: [number, number, number] = [m.position[0] - 0.6 * r * m.normal[0], m.position[1] - 0.6 * r * m.normal[1], m.position[2] - 0.6 * r * m.normal[2]];
    return { center: c, radius: r, kind: "mark", normal: m.normal, ...color };
  });
  return [...eyes, ...marks];
}
