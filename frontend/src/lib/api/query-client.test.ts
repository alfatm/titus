/**
 * The cache's retry rules, the half every query inherits without saying so: an `RpcError` is an answer — asking
 * again would not change it — and a transport fault is asked exactly one more time.
 */

import { QueryObserver } from '@tanstack/svelte-query';
import { describe, expect, it, vi } from 'vitest';
import { queryClient } from './query-client';
import { RpcError } from './generated';

/** Runs the query through the client's own defaults and waits for it to fail. */
async function fail(queryKey: string[], queryFn: () => Promise<never>): Promise<void> {
	const observer = new QueryObserver(queryClient, {
		queryKey,
		queryFn,
		// Back off zero, not the default minute-scale ladder: the retries are the thing measured, their spacing is not.
		retryDelay: 0
	});
	await new Promise<void>((resolve) => {
		const unsubscribe = observer.subscribe((result) => {
			if (result.isError) {
				unsubscribe();
				resolve();
			}
		});
	});
}

describe('queryClient retry', () => {
	it('never retries an RpcError', async () => {
		const queryFn = vi.fn(() => Promise.reject(new RpcError(200, [{ code: 'internal_error' }])));
		await fail(['retry-rpc-error'], queryFn);
		expect(queryFn).toHaveBeenCalledOnce();
	});

	it('retries a transport fault exactly once', async () => {
		const queryFn = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
		await fail(['retry-transport-fault'], queryFn);
		expect(queryFn).toHaveBeenCalledTimes(2);
	});
});
