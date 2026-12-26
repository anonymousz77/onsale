import type { Pose } from '../../world/cues';

/** Where m1 starts the act's name, as a share of the window's height: on the white skirts under the stands. */
export const TITLE_AT = 465 / 844;

/**
 * The phone landing pose for the real card. The tall pose was composed for m1's card; the card the plan asks for is taller
 * (price, waiting line and "Watch it sell"), which lifts the title onto the seated crowd. When it does, the arena shrinks
 * toward the header line, so the bunting stays in view and the skirts land under the title again. Never below 60 percent.
 * Returns null when the pose needs no change (wide windows, or the title already starts at or below the skirts).
 */
export function composeTall(p: Pose, W: number, H: number, head: number, titleTop: number): Pose | null {
  if (W / H >= 0.9) return null;
  const goal = TITLE_AT * H;
  if (titleTop >= goal) return null;
  const s = Math.max(0.6, (titleTop - head) / (goal - head));
  // Narrower than it was composed for: open the lens as the cue does, then by 1/s more.
  const half = (Math.tan((p.fov * Math.PI) / 360) * Math.max(1, 0.46 / (W / H))) / s;
  const offY = p.off?.[1] ?? 0, centre = H / 2 - offY * H, moved = head + s * (centre - head);
  return { ...p, fov: (Math.atan(half) * 360) / Math.PI, off: [p.off?.[0] ?? 0, (H / 2 - moved) / H] };
}
