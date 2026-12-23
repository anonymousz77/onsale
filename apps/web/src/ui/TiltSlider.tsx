import { useEffect, useRef } from 'react';
import { Slider } from '@base-ui/react/slider';
import { reduced, spring } from './motion';

/** Velocity tilt. The value is a little signboard on the knob that swings back when you drag it fast. */
export function TiltSlider({ label, value, onChange, min, max, step }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number }) {
  const sign = useRef<HTMLSpanElement>(null), last = useRef({ v: value, t: 0 }), s = useRef<ReturnType<typeof spring> | null>(null), rest = useRef(0);
  useEffect(() => { s.current = spring(1, ([a = 0]) => { if (sign.current) sign.current.style.rotate = `${a}deg`; }, 180, 15); return () => s.current?.stop(); }, []);
  const change = (v: number) => {
    const now = performance.now(), dt = Math.max(16, now - last.current.t), speed = ((v - last.current.v) / (max - min)) / (dt / 1000);
    last.current = { v, t: now };
    if (!reduced()) { s.current?.to(Math.max(-24, Math.min(24, -speed * 14))); clearTimeout(rest.current); rest.current = window.setTimeout(() => s.current?.to(0), 70); }
    onChange(v);
  };
  return (
    <Slider.Root className="ts" value={value} onValueChange={(v) => change(v as number)} min={min} max={max} step={step}>
      <Slider.Label className="ts-label">{label}</Slider.Label>
      <Slider.Control className="ts-control"><Slider.Track className="ts-track"><Slider.Indicator className="ts-fill" />
        <Slider.Thumb className="ts-thumb"><span ref={sign} className="ts-sign" aria-hidden>{value}</span></Slider.Thumb></Slider.Track></Slider.Control>
    </Slider.Root>
  );
}
