import { useMemo } from 'react';
import { encode } from 'uqr';
import { Flag } from './Flag';

/** A QR code as one SVG path, always dark on white, with the quiet border scanners need. */
export function Qr({ text, label }: { text: string; label: string }) {
  const { d, n } = useMemo(() => {
    const { data, size } = encode(text, { ecc: 'L', border: 0 }); let out = '';
    data.forEach((row, y) => { for (let x = 0; x < size; x++) if (row[x]) { let w = 1; while (row[x + w]) w++; out += `M${x} ${y}h${w}v1h-${w}z`; x += w; } });
    return { d: out, n: size };
  }, [text]);
  return <svg className="qr" viewBox={`-4 -4 ${n + 8} ${n + 8}`} role="img" aria-label={label} shapeRendering="crispEdges"><path fill="#FCFAF5" d={`M-4-4h${n + 8}v${n + 8}H-4z`} /><path fill="#10272B" d={d} /></svg>;
}

type Props = { section: string; row: number | string; seat: number | string; event: string; when: string; where: string; order: string;
  /** The signed code. null while the ticket is still being issued. */
  code: string | null;
  /** Shown in place of the code when there is none. */
  note?: string;
  /** Opens the code full screen, for the door. */
  onShow?: () => void };
/** A flag laid flat: heading strip and grommets, three halyards that spell the seat, then the code. No two look alike. */
export function Ticket({ section, row, seat, event, when, where, order, code, note = 'On its way', onShow }: Props) {
  const name = /^\d/.test(section) ? `Section ${section}` : section, seatName = `${name}, Row ${row}, Seat ${seat}`;
  const spell = (v: string | number) => [...String(v).replace(/^Floor /, '')].map((c, i) => <Flag key={i} code={c} />);
  const qr = code && <Qr text={code} label={`Entry code for ${seatName}`} />;
  return (
    <div className="tk-box"><article className="tk" aria-label={seatName}>
      <div className="tk-head" aria-hidden><i /><i /></div>
      <dl className="tk-fly">{([['Section', section.replace(/^Floor /, '')], ['Row', row], ['Seat', seat]] as const).map(([k, v]) => <div key={k}><span className="tk-flags" aria-hidden>{spell(v)}</span><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <div className="tk-body">
        <div className="tk-say"><h2>{event}</h2><p>{when}<br />{where}</p></div>
        {qr ? (onShow ? <button type="button" className="tk-qr" onClick={onShow} aria-label={`Show the entry code for ${seatName} full screen`}>{qr}</button> : <div className="tk-qr">{qr}</div>) : <div className="tk-qr tk-wait" role="status">{note}</div>}
        <p className="tk-no">Order {order}</p>
      </div>
    </article></div>
  );
}
