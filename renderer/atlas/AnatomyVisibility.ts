import { createContext } from "react";
import type { SurgicalModuleStep } from "./types";

// Only the atlas context layers read this. The generated target meshes stay mounted.
export const IsolateOperativeField = createContext(false);

export const FadeTissue = createContext(false);

export function isCloseCutaway(step: Pick<SurgicalModuleStep, "camera" | "transparentPatient">): boolean {
  const { position, target } = step.camera;
  return step.transparentPatient && Math.hypot(
    position[0] - target[0], position[1] - target[1], position[2] - target[2],
  ) <= 3.6;
}

export function startsWithFadedTissue(step: SurgicalModuleStep): boolean {
  return isCloseCutaway(step) && /(?:^|-)(danger|risk)(?:-|$)/i.test(step.id);
}
