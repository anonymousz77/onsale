import { Switch } from '@base-ui/react/switch';
import { useReady } from './motion';

/** Toggle squash. The square knob travels in one element and deforms in another. */
export function SquashSwitch({ label, checked, onChange, hideLabel }: { label: string; checked: boolean; onChange: (on: boolean) => void; hideLabel?: boolean }) {
  const ref = useReady<HTMLLabelElement>();
  return (
    <label className="sq" ref={ref}>
      {/* The words are for the eye; the switch carries the same name, so a screen reader says it once, not twice. */}
      <span className={hideLabel ? 'sr' : 'sq-text'} aria-hidden={!hideLabel || undefined}>{label}</span>
      <Switch.Root className="sq-track" aria-label={label} aria-labelledby={undefined} checked={checked} onCheckedChange={(on) => onChange(on)}><Switch.Thumb className="sq-thumb"><i /></Switch.Thumb></Switch.Root>
    </label>
  );
}
