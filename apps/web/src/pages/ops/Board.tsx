import type { Stats } from '../../lib/api';
import { Flag } from '../../ui/Flag';
import { GROUPS, series, value, valueText, type Metric } from './model';

const W = 86;
const H = 22;

/** A plain polyline of the samples this page has seen, 86 × 22. Its label names the latest value. */
function Trend({ name, values, latest }: { name: string; values: number[]; latest: string }) {
  if (values.length < 2) return <span className="op-trend" aria-hidden />;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo;
  const step = (W - 2) / (values.length - 1);
  const points = values
    .map((v, i) => `${(1 + i * step).toFixed(1)},${(span === 0 ? H / 2 : H - 2 - ((v - lo) / span) * (H - 4)).toFixed(1)}`)
    .join(' ');
  return (
    <svg className="op-trend" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${name}, last ${values.length} updates, latest ${latest}`}>
      <polyline points={points} />
    </svg>
  );
}

function Row({ metric, history }: { metric: Metric; history: Stats[] }) {
  const text = valueText(metric.key, value(metric.key, history));
  return (
    // A list group holds only its term and value, so the flag rides in the term and the trend in the value; both are
    // laid out with display: contents, keeping the row's four grid columns.
    <div className="op-row">
      <dt>
        <span className="hoist op-hoist">
          <Flag code={metric.flag} />
        </span>
        <span className="op-name">{metric.name}</span>
      </dt>
      <dd>
        <span className="num op-num">
          {text === '—' ? (
            <>
              <span aria-hidden>—</span>
              <span className="sr-only">Measuring</span>
            </>
          ) : (
            text
          )}
        </span>
        <Trend name={metric.name} values={series(metric.key, history)} latest={text} />
      </dd>
    </div>
  );
}

function Bones() {
  return (
    <div className="op-row sk" aria-busy="true">
      <span className="sk-bones op-bones">
        <i className="sk-bone" />
        <i className="sk-bone" />
        <i className="sk-bone" />
      </span>
      <span className="sk-real" />
    </div>
  );
}

/** The twelve numbers, minus the heading on the left, in four groups. Skeleton rows the size of the real ones while loading. */
export function Board({ history }: { history: Stats[] }) {
  return (
    <>
      {GROUPS.map((g, i) => (
        <section key={g.name} className="op-group" aria-labelledby={`op-g${i}`}>
          <h2 id={`op-g${i}`}>{g.name}</h2>
          {history.length ? (
            <dl>
              {g.rows.map((m) => (
                <Row key={m.key} metric={m} history={history} />
              ))}
            </dl>
          ) : (
            <div>
              {g.rows.map((m) => (
                <Bones key={m.key} />
              ))}
            </div>
          )}
        </section>
      ))}
    </>
  );
}
