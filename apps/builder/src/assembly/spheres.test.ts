import { describe, expect, it } from "vitest";
import type { MarkInstance } from "@crochetbuilder/engine";
import { sceneSpheres, threadRadius } from "./spheres.js";

const frame = { normal: [0, 0, 1] as [number, number, number], right: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] };
const mark = (m: Partial<MarkInstance>): MarkInstance => ({ placement: "m", position: [0, 0, 10], size: 6, shape: "dot", ...frame, ...m });

describe("sceneSpheres", () => {
  it("is empty without a scene", () => {
    expect(sceneSpheres(null)).toEqual([]);
  });

  it("sets eyes half sunk and a spot mostly sunk, keeping its colour", () => {
    const out = sceneSpheres({
      eyes: [{ placement: "e", position: [1, 2, 3], normal: [0, 0, 1], diameter: 12 }],
      marks: [mark({ color: "rosa" })],
    });
    expect(out[0]).toEqual({ center: [1, 2, 3], radius: 6, kind: "eye" });
    expect(out[1]).toMatchObject({ kind: "mark", radius: 3, color: "rosa" });
    expect(out[1]!.center[2]).toBeCloseTo(10 - 0.6 * 3, 9);
  });

  it("turns lines and smiles into thread along their path, ovals into flat patches", () => {
    const path: [number, number, number][] = [
      [-10, 0, 10],
      [0, -3, 10],
      [10, 0, 10],
    ];
    const [smile, oval, noPath] = sceneSpheres({
      eyes: [],
      marks: [mark({ shape: "smile", size: 25, path, color: "schwarz" }), mark({ shape: "oval", size: 14 }), mark({ shape: "line" })],
    });
    expect(smile).toMatchObject({ kind: "thread", path, normal: [0, 0, 1], color: "schwarz", radius: threadRadius(25) });
    expect(oval).toMatchObject({ kind: "patch", radius: 7, center: [0, 0, 10], ...frame });
    expect(oval!.color).toBeUndefined();
    // A line the engine could not lay out stays a spot.
    expect(noPath!.kind).toBe("mark");
  });

  it("thickens thread with the detail, within bounds", () => {
    expect(threadRadius(5)).toBe(1);
    expect(threadRadius(20)).toBeCloseTo(1.4, 9);
    expect(threadRadius(80)).toBe(2.2);
  });
});
