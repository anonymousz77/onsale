import type { ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';

/** Origin-aware menu: grows out of whatever opened it, wherever there was room to put it. */
export function OriginMenu({ trigger, label, items }: { trigger: ReactNode; /** Only when the trigger has no words of its own, like the flag. */ label?: string; items: { label: string; onSelect: () => void }[] }) {
  return (
    <Menu.Root>
      <Menu.Trigger className="om-trigger" aria-label={label}>{trigger}</Menu.Trigger>
      <Menu.Portal><Menu.Positioner sideOffset={8} align="end" className="om-pos">
        <Menu.Popup className="om-pop">{items.map((i) => <Menu.Item key={i.label} className="om-item" onClick={i.onSelect}>{i.label}</Menu.Item>)}</Menu.Popup>
      </Menu.Positioner></Menu.Portal>
    </Menu.Root>
  );
}
