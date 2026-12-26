import { describe, expect, it } from 'vitest';
import { CUES } from '../../world/cues';
import { TITLE_AT, composeTall } from './compose';

const p = CUES.landing.tall;
// Where a direction at tangent `a` from the camera's axis lands on screen, in px from the top.
const screenY = (fov: number, offY: number, H: number, a: number) => H / 2 - offY * H + (a / Math.tan((fov * Math.PI) / 360)) * (H / 2);
// The tangent that lands at screen y under a pose.
const tangentAt = (fov: number, offY: number, H: number, y: number) => ((y - (H / 2 - offY * H)) / (H / 2)) * Math.tan((fov * Math.PI) / 360);

describe('composeTall: the phone landing keeps the title on the stand skirts whatever the card measures', () => {
  it('leaves the camera alone when the title already starts where the picture puts it, or lower', () => {
    expect(composeTall(p, 390, 844, 52, TITLE_AT * 844)).toBeNull();
    expect(composeTall(p, 390, 844, 52, TITLE_AT * 844 + 40)).toBeNull();
  });

  it('when a taller card lifts the title, shrinks the arena toward the header so the skirts land under the title', () => {
    const H = 844, head = 52, title = 355;
    const pose = composeTall(p, 390, H, head, title)!;
    expect(pose).not.toBeNull();
    expect(pose.fov).toBeGreaterThan(p.fov);
    // What sat on the header line still does: the bunting stays in view.
    const atHead = tangentAt(p.fov, p.off![1], H, head);
    expect(screenY(pose.fov, pose.off![1], H, atHead)).toBeCloseTo(head, 3);
    // What sat where the picture starts the title (the skirts) now sits where the title starts.
    const skirts = tangentAt(p.fov, p.off![1], H, TITLE_AT * H);
    expect(screenY(pose.fov, pose.off![1], H, skirts)).toBeCloseTo(title, 3);
    expect(pose.off![0]).toBe(p.off![0]);
  });

  it('never shrinks the arena below 60 percent, however tall the card gets', () => {
    const H = 844, head = 52;
    const pose = composeTall(p, 390, H, head, 120)!;
    expect(Math.tan((p.fov * Math.PI) / 360) / Math.tan((pose.fov * Math.PI) / 360)).toBeCloseTo(0.6, 3);
  });

  it('leaves wide windows to their own pose', () => {
    expect(composeTall(p, 1440, 900, 60, 200)).toBeNull();
  });
});
