import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { errorMessage } from '../scripts/api';
import { Fault, Loading } from './ui';

/** Shows the states of a request. A failed refresh keeps the data that is already on screen. */
export function Loaded<T>({ query, children }: { query: UseQueryResult<T>; children(data: T): ReactNode }) {
  const retry = () => void query.refetch();
  if (query.data === undefined) {
    return query.isError
      ? <Fault message={errorMessage(query.error)} retrying={query.isFetching} onRetry={retry} />
      : <Loading />;
  }
  return (
    <>
      {query.isError && (
        <Fault message={`This may be out of date. ${errorMessage(query.error)}`} retrying={query.isFetching} onRetry={retry} />
      )}
      {children(query.data)}
    </>
  );
}
