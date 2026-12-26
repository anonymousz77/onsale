import { Tabs } from '@base-ui/react/tabs';

/**
 * Tab pill glide. A second copy of the labels, dark on yellow, sits on top and is clipped to a swallowtail over the
 * active tab. The leading edge arrives first and the trailing edge catches up, so the flag stretches as it moves.
 */
export function GlideTabs<T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: { value: T; label: string }[]; label: string }) {
  return (
    <Tabs.Root value={value} onValueChange={(v) => onChange(v as T)}>
      <Tabs.List className="gt" aria-label={label} activateOnFocus>
        {items.map((i) => <Tabs.Tab key={i.value} value={i.value} className="gt-tab">{i.label}</Tabs.Tab>)}
        <Tabs.Indicator className="gt-ind" aria-hidden>{items.map((i) => <span key={i.value} className="gt-tab">{i.label}</span>)}</Tabs.Indicator>
      </Tabs.List>
    </Tabs.Root>
  );
}
