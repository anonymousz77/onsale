import { useState } from 'react';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Radio } from '@base-ui/react/radio';

/** The test cards, as a radio list. The yellow flag glides to the chosen one: its leading edge arrives first. There is no card number field, ever. */
export function CardPicker<T extends string>({ label, value, onChange, cards, disabled }: { label: string; value: T; onChange: (v: T) => void; cards: { value: T; name: string; note: string }[]; disabled?: boolean }) {
  const at = Math.max(0, cards.findIndex((c) => c.value === value)), [move, setMove] = useState({ at, dir: 'down' });
  if (move.at !== at) setMove({ at, dir: at < move.at ? 'up' : 'down' });
  return (
    <RadioGroup className="cp" aria-label={label} value={value} onValueChange={(v) => onChange(v as T)} disabled={disabled} style={{ ['--at' as string]: at }}>
      <span className="cp-flag" data-dir={move.dir} aria-hidden />
      {cards.map((c) => <label key={c.value} className="cp-row" data-on={c.value === value || undefined}><Radio.Root value={c.value} className="cp-box"><Radio.Indicator className="cp-in" /></Radio.Root><b>{c.name}</b><small>{c.note}</small></label>)}
    </RadioGroup>
  );
}
