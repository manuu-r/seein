import { describe, expect, it } from "vitest";
import { isCloseCutaway } from "../renderer/atlas/AnatomyVisibility.js";
import { resolveAtlasRenderProfile } from "../renderer/atlas/AtlasModuleHost.js";

describe("atlas render profile", () => {
  it("keeps the interactive scene at full quality", () => {
    expect(resolveAtlasRenderProfile(false, true)).toEqual({
      showOperatingRoom: true,
      shadows: true,
      dpr: [1, 1.5],
      antialias: true,
      preserveDrawingBuffer: true,
    });
    expect(resolveAtlasRenderProfile(false, false).showOperatingRoom).toBe(false);
  });

  it("keeps anatomy but removes non-placement raster cost from headless QA", () => {
    expect(resolveAtlasRenderProfile(true, true)).toEqual({
      showOperatingRoom: false,
      shadows: false,
      dpr: 1,
      antialias: false,
      preserveDrawingBuffer: false,
    });
  });
});

it("isolates only close cutaways and measures distance relative to the target", () => {
  const camera = { position: [5, 4, 3], target: [5, 4, 0], fov: 38 } as const;
  expect(isCloseCutaway({ camera, transparentPatient: true })).toBe(true);
  expect(isCloseCutaway({ camera, transparentPatient: false })).toBe(false);
  expect(isCloseCutaway({ camera: { ...camera, target: [0, 0, 0] }, transparentPatient: true })).toBe(false);
});
