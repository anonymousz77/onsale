# 5. Request-driven admission instead of a leader-elected loop

**Status:** accepted (replaces the admitter loop)

## Context

The waiting room admitted buyers from a background loop. Every API instance ran it, and
a short-lived Redis lock elected one of them to admit `ADMIT_RATE_PER_SEC` buyers every
second. That needs a process that stays alive between requests. Serverless functions
(Vercel) don't: they run while a request is in flight and are frozen otherwise, so the
loop either never runs or runs in many short-lived copies. The loop also needed an idle
detector so a quiet demo didn't spend Redis commands renewing its lock all day.

## Decision

- Admission runs inside the requests that need it: queue join, queue poll, and the crowd
  simulator's own polling. No leader and no loop.
- One Lua script does the whole step atomically. It keeps a per-event `lastAdmitAt`.
  When at least one 1-second tick has passed it admits `rate × elapsed`, with elapsed
  capped at 5 seconds, and sets `lastAdmitAt` to now. Inside a tick it returns at once.
- The capacity limit (`MAX_ACTIVE_SESSIONS`), heartbeats and claim windows (ADR 4) stay
  enforced in the same script, so safety is unchanged.
- Admission only happens while the event's onsale window is open.

## Consequences

- Any number of instances, long-running or serverless, can serve the queue. Fifty
  concurrent polls inside one tick admit exactly one batch.
- Admission only happens while someone is polling. That is exactly when it is needed:
  buyers waiting in line poll every second or two. A line nobody watches doesn't move,
  and the heartbeats would drop those buyers anyway.
- After a quiet spell, the first poll admits at most 5 seconds' worth of buyers, so a
  gap in traffic can't release a flood onto the seat map.
- Every queue poll costs one extra, cheap Redis call. Within a tick the script exits
  after one `GET`.
- Ticks use the calling server's clock. Instances with skewed clocks can make one tick a
  little shorter or longer. The capacity limit still holds, because it doesn't depend on
  tick timing.
