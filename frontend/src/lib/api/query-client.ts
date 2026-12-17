/**
 * The one query cache, and the defaults every query inherits.
 *
 * A module-level singleton, correct only because the app is client-rendered (`+layout.ts`'s `ssr = false`): under
 * SSR it would serve one user's cached data to the next request, and would have to move into the root layout.
 */

import { QueryClient } from '@tanstack/svelte-query';
import { RpcError } from './generated';

/** Served without a background refetch this long: TanStack's default of zero refetches on every remount. */
const STALE_TIME_MS = 30_000;

/** Longer than `staleTime` on purpose: an evicted entry means a spinner, a stale one paints and refreshes. */
const GC_TIME_MS = 5 * 60_000;

export const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			staleTime: STALE_TIME_MS,
			gcTime: GC_TIME_MS,
			// Transport faults are retried once; an `RpcError` is an answer, and asking again would not change it.
			retry: (failureCount, error) => failureCount < 1 && !(error instanceof RpcError),
			refetchOnWindowFocus: false
		},
		mutations: {
			// A mutation is not idempotent in general, so a retry is the caller's decision.
			retry: 0
		}
	}
});
