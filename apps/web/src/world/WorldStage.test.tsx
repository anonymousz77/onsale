import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { softwareRenderer, useWorldFailed, WorldStage } from './WorldStage';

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

describe('softwareRenderer', () => {
  it('knows the renderers that draw on the processor', () => {
    expect(softwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')).toBe(true);
    expect(softwareRenderer('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe(true);
    expect(softwareRenderer('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(true);
  });
  it('leaves real graphics cards alone, and an unknown name too', () => {
    expect(softwareRenderer('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(false);
    expect(softwareRenderer('Apple GPU')).toBe(false);
    expect(softwareRenderer('Adreno (TM) 640')).toBe(false);
    expect(softwareRenderer('')).toBe(false);
  });
});
