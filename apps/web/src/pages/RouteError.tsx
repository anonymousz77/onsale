import { useEffect } from 'react';
import { Link, isRouteErrorResponse, useRouteError } from 'react-router';
import { NotFound } from './NotFound';
import { reportError } from '../lib/monitoring';

/** Shown when a screen throws while rendering or loading, instead of a blank page. */
export function RouteError() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  useEffect(() => {
    if (!notFound) reportError(error);
  }, [error, notFound]);
  if (notFound) return <NotFound />;
  return (
    <div className="center-msg">
      <div>
        <h1>Something went wrong</h1>
        <p>This page hit a problem. Your seats and orders are safe on our side; reloading usually fixes it.</p>
        <p style={{ marginTop: 16 }}>
          <Link to="/">Go to the event</Link>
        </p>
      </div>
    </div>
  );
}
