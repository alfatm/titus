<!--
	Test-only. A `QueryClientProvider` for `@testing-library/svelte`'s `wrapper` option: `createQuery` throws without
	one, and component tests render without the root `+layout.svelte` that provides it. Retries are off, so a failing
	query settles at once; a test that acts on the cache itself hands its own `client` in through `wrapperProps`.
-->
<script lang="ts" module>
	import { QueryClient } from '@tanstack/svelte-query';

	/** A cache with retries off, as every component test wants it. */
	export function testQueryClient(): QueryClient {
		return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	}
</script>

<script lang="ts">
	import { QueryClientProvider } from '@tanstack/svelte-query';
	import type { Snippet } from 'svelte';

	let { children, client = testQueryClient() }: { children: Snippet; client?: QueryClient } = $props();
</script>

<QueryClientProvider {client}>
	{@render children()}
</QueryClientProvider>
