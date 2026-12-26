import { useEffect, useRef, useState } from 'react';
import type { Stats } from '../lib/api';
import { opsPollMs, useEvent, useStats } from '../lib/hooks';
import { REPO_URL } from '../components/Header';
import { useFly } from '../lib/signal';
import { say } from '../lib/say';
import { Flag } from '../ui/Flag';
import { Board } from './ops/Board';
import { Controls } from './ops/Controls';
import { OpsArena } from './ops/OpsArena';
import { Owners } from './ops/Owners';
import { formatClock, keep, value } from './ops/model';
import './ops.css';

/**
 * Live ops (plan 9.8). The arena is the live sale; on the left, the seats sold twice; on the right, the other eleven numbers
 * with trend lines from this page's own polls, and the crowd controls at the bottom.
 */
export function OpsPage() {
  const { data: event, isError: eventLost } = useEvent();
  const { data: stats, isError: statsLost, dataUpdatedAt } = useStats(event?.id, opsPollMs);
  const [history, setHistory] = useState<Stats[]>([]);
  const [resetting, setResetting] = useState(false);
  const lost = statsLost || (eventLost && !event);

  useFly(resetting ? 'B' : lost ? 'F' : 'A', resetting ? 'Resetting the sale' : lost ? 'Connection lost' : 'Live ops');

  useEffect(() => {
    if (stats) setHistory((h) => keep(h, stats));
  }, [stats]);

  // Nobody should miss it if it ever happens.
  const oversold = stats?.sales.oversold ?? 0;
  const told = useRef(0);
  useEffect(() => {
    if (oversold > 0 && oversold !== told.current) say(`${oversold} ${oversold === 1 ? 'seat' : 'seats'} sold twice.`);
    told.current = oversold;
  }, [oversold]);

  const poll = opsPollMs(stats) / 1000;
  return (
    <div className="op">
      <OpsArena
        eventId={event?.id}
        waiting={stats?.queue.waiting ?? 0}
        letIn={value('letIn', history) ?? 0}
        sold={stats?.sales.ticketsSold ?? null}
        poll={poll}
        at={stats ? dataUpdatedAt : 0}
      />
      <Owners sales={stats?.sales} />
      <div className="op-side">
        <div className="op-board solid" aria-busy={!stats || undefined}>
          {lost && (
            <p className="op-lost" role="status">
              <span className="hoist">
                <Flag code="F" />
              </span>
              <span>{stats ? `Last update ${formatClock(dataUpdatedAt)}. Trying again.` : 'Can’t reach the box office. Trying again.'}</span>
            </p>
          )}
          <Board history={history} />
        </div>
        {event && stats ? (
          <Controls eventId={event.id} stats={stats} onReset={() => setHistory([])} onResetting={setResetting} />
        ) : (
          <div className="op-ctl solid sk" aria-busy="true">
            <div className="sk-bones op-ctl-bones">
              <i className="sk-bone" />
              <i className="sk-bone" />
            </div>
            <div className="sk-real" />
          </div>
        )}
      </div>
      <div className="op-why">
        <section className="op-card solid">
          <h2>Why nobody gets the same seat twice</h2>
          <p>
            Holding a seat is one atomic step in Redis, so two people can’t both hold it. And a rule in the database lets each seat
            belong to one order at most, so even if the first guard failed, the second would refuse the sale.
          </p>
        </section>
        <section className="op-card solid">
          <h2>What the simulated buyers do</h2>
          <p>
            They join the same line you do and wait their turn. Once let in, they pick one to four seats side by side. If someone
            holds those first, they try again, and after four misses they give up. They pay with test cards, and about one in twelve
            is refused.
          </p>
          <p>
            For load from outside, see the <a href={`${REPO_URL}/tree/main/load`}>k6 load-test results</a> in the repository.
          </p>
        </section>
      </div>
    </div>
  );
}
