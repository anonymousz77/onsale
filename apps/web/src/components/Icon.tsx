/** The few icons the site needs: 24 px grid, 2.4 px strokes, square ends. The flags do the rest. */
const PATHS = {
  search: 'M10.5 4a6.5 6.5 0 1 1 0 13a6.5 6.5 0 0 1 0-13zM15.3 15.3L21 21',
  close: 'M5 5l14 14M19 5L5 19',
  chevron: 'M6 9l6 6l6-6',
  check: 'M4 12.5l5.2 5.2L20 7',
  download: 'M12 3v12M6.5 10l5.5 5.5L17.5 10M4 20h16',
  link: 'M10 14l4-4M8.5 11.5L6 14a3.5 3.5 0 0 0 5 5l2.5-2.5M15.5 12.5L18 10a3.5 3.5 0 0 0-5-5l-2.5 2.5',
  more: 'M5 12h.5M12 12h.5M19 12h.5',
  eye: 'M2 12s3.6-7 10-7s10 7 10 7s-3.6 7-10 7s-10-7-10-7zM12 9a3 3 0 1 1 0 6a3 3 0 0 1 0-6z',
  alert: 'M12 3l10 18H2zM12 10v5M12 18h.01',
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  const dots = name === 'more';
  return (
    <svg className={`icon ${className ?? ''}`} viewBox="0 0 24 24" aria-hidden focusable="false">
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth={dots ? 4 : 2.4} strokeLinecap="square" />
    </svg>
  );
}
