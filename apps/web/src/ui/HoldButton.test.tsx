import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HoldButton } from './HoldButton';

/** The fill's animation, as far as the button can see it: how long it has run and whether it is going. */
type Fake = { playState: string; currentTime: number; playbackRate: number; onfinish: (() => void) | null; updatePlaybackRate: (r: number) => void; cancel: () => void };
let anim: Fake;

beforeEach(() => {
  HTMLElement.prototype.animate = vi.fn(() => {
    anim = {
      playState: 'running',
      currentTime: 0,
      playbackRate: 1,
      onfinish: null,
      updatePlaybackRate(r) { this.playbackRate = r; },
      cancel() { this.playState = 'idle'; },
    };
    return anim as unknown as Animation;
  }) as unknown as typeof HTMLElement.prototype.animate;
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

/** A native event stamped with the moment it happened, as the browser does for real input. */
function send(el: Element, type: string, timeStamp: number, init: Record<string, unknown> = {}) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'timeStamp', { value: timeStamp });
  if ('pointerId' in init) Object.defineProperty(e, 'pointerId', { value: init.pointerId });
  act(() => { el.dispatchEvent(e); });
}

describe('HoldButton', () => {
  it('calls a quick tap a tap even when a busy page handles the release late', () => {
    const confirm = vi.fn();
    render(<HoldButton onConfirm={confirm}>Hold to leave the line</HoldButton>);
    const b = screen.getByRole('button');
    send(b, 'pointerdown', 1000, { pointerId: 1, button: 0 });
    anim.currentTime = 600; // the page was busy: by the time the release is handled, the fill has run 600 ms
    send(b, 'pointerup', 1040, { pointerId: 1 });
    expect(b).toHaveTextContent('Keep holding');
    expect(anim.playbackRate).toBeLessThan(0); // and it drains
    expect(confirm).not.toHaveBeenCalled();
  });

  it('says nothing when a press was long but let go before the end', () => {
    render(<HoldButton onConfirm={vi.fn()}>Hold to leave the line</HoldButton>);
    const b = screen.getByRole('button');
    send(b, 'pointerdown', 1000, { pointerId: 1, button: 0 });
    anim.currentTime = 500;
    send(b, 'pointerup', 1500, { pointerId: 1 });
    expect(b).toHaveTextContent('Hold to leave the line');
    expect(anim.playbackRate).toBeLessThan(0);
  });

  it('confirms when the fill reaches the end while still held', () => {
    const confirm = vi.fn();
    render(<HoldButton onConfirm={confirm}>Hold to leave the line</HoldButton>);
    send(screen.getByRole('button'), 'pointerdown', 1000, { pointerId: 1, button: 0 });
    act(() => anim.onfinish?.());
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('takes a held Space from the keyboard, and a quick Space is a tap', () => {
    const confirm = vi.fn();
    render(<HoldButton onConfirm={confirm}>Hold to leave the line</HoldButton>);
    const b = screen.getByRole('button');
    const key = (type: string, t: number) => {
      const e = new KeyboardEvent(type, { key: ' ', bubbles: true, cancelable: true });
      Object.defineProperty(e, 'timeStamp', { value: t });
      act(() => { b.dispatchEvent(e); });
    };
    key('keydown', 0);
    anim.currentTime = 400;
    key('keyup', 30);
    expect(b).toHaveTextContent('Keep holding');
    key('keydown', 5000);
    act(() => anim.onfinish?.());
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('asks a screen reader’s bare click once more instead of asking for a hold', () => {
    const confirm = vi.fn();
    render(<HoldButton onConfirm={confirm}>Hold to leave the line</HoldButton>);
    const b = screen.getByRole('button');
    act(() => b.click());
    expect(b).toHaveTextContent('Press again to confirm');
    expect(confirm).not.toHaveBeenCalled();
    act(() => b.click());
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
