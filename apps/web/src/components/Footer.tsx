import { REPO_URL } from './Header';

const UPSTREAM_URL = 'https://github.com/Tariqali13/onsale';

/** A solid ink strip at the end of every page. */
export function Footer() {
  return (
    <footer className="ft solid">
      <p>Demo only. No real tickets, no real payments, no card numbers collected.</p>
      <p>
        Based on <a href={UPSTREAM_URL}>onsale</a> by <a href="https://tariqali.dev">Tariq Ali</a> · Extended by Lakshya Jain ·{' '}
        <a href={REPO_URL}>Source code</a>
      </p>
    </footer>
  );
}

/** On the four full-window pages the footer is below the first screen, so this short line is inside it. */
export const DemoLine = ({ className = '' }: { className?: string }) => (
  <p className={`demo-line ${className}`}>Demo only. No real tickets or payments.</p>
);
