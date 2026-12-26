/** A solid ink strip at the end of every page. */
export function Footer() {
  return (
    <footer className="ft solid">
      <p>Demo only. No real tickets, no real payments, no card numbers collected.</p>
    </footer>
  );
}

/** On the four full-window pages the footer is below the first screen, so this short line is inside it. */
export const DemoLine = ({ className = '' }: { className?: string }) => (
  <p className={`demo-line ${className}`}>Demo only. No real tickets or payments.</p>
);
