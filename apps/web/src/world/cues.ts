/** Every page is a place in the same arena. A cue is where the camera stands when you get there. */
export type Pose = { pos: [number, number, number]; at: [number, number, number]; fov: number; off?: [number, number] };
export type CueName = 'landing' | 'line' | 'hold' | 'till' | 'queue' | 'bowl' | 'order' | 'ops' | 'door' | 'behind';

/** `off` slides the picture right (+x) and up (+y) as a fraction of the window, to leave room for a panel. */
export const CUES: Record<CueName, { wide: Pose; tall: Pose }> = {
  landing: { wide: { pos: [-20.5, 43, 56], at: [2.6, 5.4, -3.6], fov: 43, off: [0.03, -0.012] }, tall: { pos: [-15, 54, 63], at: [2.5, 6, -3.6], fov: 52, off: [0, 0.2] } },
  line:    { wide: { pos: [38, 13, 27], at: [24, 1.5, 0], fov: 40, off: [0.16, 0] },         tall: { pos: [37, 17, 32], at: [25, 1, -1], fov: 46, off: [0, 0.16] } },
  hold:    { wide: { pos: [9, 11, 15], at: [4.6, 1.8, 5.4], fov: 36, off: [-0.16, 0] },         tall: { pos: [9, 13, 18], at: [4.6, 1.8, 5.4], fov: 44, off: [0, 0.16] } },
  till:    { wide: { pos: [-6, 12, 24], at: [0, 6, -12], fov: 42, off: [0.16, 0] },          tall: { pos: [-4, 14, 32], at: [0, 6, -12], fov: 48, off: [0, 0.16] } },
  queue:   { wide: { pos: [36, 14, 29], at: [24.5, 1.2, 1], fov: 38 },                         tall: { pos: [33, 15, 33], at: [24.5, 1, 0], fov: 44 } },
  bowl:    { wide: { pos: [0, 50, 41], at: [0, 1.5, 0.6], fov: 36, off: [-0.1375, 0.02] },        tall: { pos: [0, 66, 44], at: [0, 1, -0.5], fov: 40, off: [0, 0.2] } },
  order:   { wide: { pos: [19, 13, 19.5], at: [3.5, 4.2, -5], fov: 44, off: [-0.2, 0.05] },              tall: { pos: [14, 20, 32], at: [2, 5, -6], fov: 50, off: [0, 0.22] } },
  ops:     { wide: { pos: [-26, 36, 44], at: [4.5, 2, -1], fov: 42, off: [-0.1, 0.075] },       tall: { pos: [-30, 48, 56], at: [4, 2, -1], fov: 42, off: [0, 0.24] } },
  door:    { wide: { pos: [17.6, 3.6, 28], at: [20.4, 4.6, 12], fov: 42, off: [-0.2, -0.03] },                     tall: { pos: [18, 5, 33], at: [20.2, 4.2, 12], fov: 44, off: [0, 0.12] } },
  behind:  { wide: { pos: [30, 34, -44], at: [0, 4, 2], fov: 30 },                             tall: { pos: [30, 44, -56], at: [0, 4, 2], fov: 40 } },
};
