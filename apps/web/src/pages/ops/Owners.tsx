import type { Stats } from '../../lib/api';
import { owners } from './model';

const whole = new Intl.NumberFormat('en-US');

/**
 * "0 seats sold twice", readable in five seconds: three bars by number of owners on one scale (the whole house).
 * The third is drawn at full height as an empty dashed outline, so you can see how empty it is; it turns solid red if it ever isn't.
 */
export function Owners({ sales }: { sales: Stats['sales'] | undefined }) {
  if (!sales) {
    return (
      <section className="op-own solid sk" aria-busy="true" aria-label="Seats sold twice">
        <div className="sk-bones op-own-bones">
          <i className="sk-bone" />
          <i className="sk-bone" />
          <i className="sk-bone" />
        </div>
        <div className="sk-real" />
      </section>
    );
  }
  const { none, one, two } = owners(sales);
  const bad = two > 0;
  const of = Math.max(1, sales.capacity);
  return (
    <section className="op-own solid" aria-labelledby="op-twice" data-bad={bad || undefined}>
      <h1 id="op-twice" className="tnum">
        {whole.format(two)} {two === 1 ? 'seat' : 'seats'} sold twice
      </h1>
      <p>
        {bad
          ? 'This should never happen. Every seat can belong to one order, and this count comes straight from the database.'
          : 'Every seat can belong to one order. If two buyers press Pay on the same seat, the database refuses the second one.'}
      </p>
      <ul className="op-bars" aria-label="Seats by number of owners">
        <li className="op-bar" data-kind="none">
          <span className="op-col">
            <b className="op-fill" style={{ height: `${(none / of) * 100}%` }}>
              <span className="num">{whole.format(none)}</span>
            </b>
          </span>
          <span className="op-axis">No owner yet</span>
        </li>
        <li className="op-bar" data-kind="one">
          <span className="op-col">
            <b className="op-fill" style={{ height: `${(one / of) * 100}%` }}>
              <span className="num">{whole.format(one)}</span>
            </b>
          </span>
          <span className="op-axis">One owner</span>
        </li>
        <li className="op-bar" data-kind="two" data-bad={bad || undefined}>
          <span className="op-col">
            <b className="op-fill">
              <span className="num">{whole.format(two)}</span>
            </b>
          </span>
          <span className="op-axis">Two or more</span>
        </li>
      </ul>
    </section>
  );
}
