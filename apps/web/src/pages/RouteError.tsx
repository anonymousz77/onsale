import { Link, isRouteErrorResponse, useRouteError } from 'react-router';
import { NotFound } from './NotFound';

/** Shown when a screen throws while rendering or loading, instead of a blank page. */
export function RouteError() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFound />;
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
