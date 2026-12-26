import { memo } from 'react';
import { flagSvg } from '../world/flagArt';

/** One signal flag. Decorative unless you give it a title. */
export const Flag = memo(function Flag({ code, title, className }: { code: string; title?: string; className?: string }) {
  return <span className={`flag ${className ?? ''}`} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} dangerouslySetInnerHTML={{ __html: flagSvg(code) }} />;
});
/** A run of flags on a strip of sky: white flags disappear on white panels, so they always get their sky. */
export const Hoist = ({ text }: { text: string }) => <span className="hoist" aria-hidden>{[...text.replace(/^Floor /, '').replace(/[^A-Za-z0-9]/g, '')].map((c, i) => <Flag key={i} code={c} />)}</span>;
