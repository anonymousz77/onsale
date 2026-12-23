import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorldFailed, WorldStage } from './WorldStage';

function Probe() {
  return <p>{useWorldFailed() ? 'failed' : 'not failed'}</p>;
}

afterEach(() => vi.useRealTimers());

describe('useWorldFailed', () => {
  it('is false while the 3D is still starting, so pages do not fetch their stills for nothing', () => {
    vi.useFakeTimers();
    render(<WorldStage><Probe /></WorldStage>);
    expect(screen.getByText('not failed')).toBeInTheDocument();
  });

  it('turns true when the machine cannot run 3D (no WebGL here)', async () => {
    vi.useFakeTimers();
    render(<WorldStage><Probe /></WorldStage>);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByText('failed')).toBeInTheDocument();
  });

  it('is true outside a stage: no stage, no 3D', () => {
    render(<Probe />);
    expect(screen.getByText('failed')).toBeInTheDocument();
  });
});
