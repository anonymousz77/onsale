import { useEffect } from 'react';
import { isRouteErrorResponse, useLocation, useRouteError } from 'react-router';
import { NotFound } from './NotFound';
import { StatePage } from '../components/StatePage';
import { FlagButton } from '../ui/FlagButton';
import { reportError } from '../lib/report';

/** Shown when a screen throws while rendering or loading, instead of a blank page. */
export function RouteError() {
  const error = useRouteError();
  const { pathname } = useLocation();
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  useEffect(() => {
    if (!notFound) reportError(error);
  }, [error, notFound]);
  if (notFound) return <NotFound />;
  const money = pathname.startsWith('/seats') || pathname.startsWith('/orders');
  const reload = <FlagButton onClick={() => location.reload()}>Reload the page</FlagButton>;
  return money ? (
    <StatePage flag="J" heading="Something broke on this page" action={reload}>
      <p>Your seats and orders are safe on the server. Reload to carry on.</p>
    </StatePage>
  ) : (
    <StatePage flag="J" heading="This page caught fire" action={reload}>
      <p>Nothing you bought is lost. Reload and carry on where you were.</p>
    </StatePage>
  );
}
