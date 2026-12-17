<!--
	Test-only. A `QueryClientProvider` for `@testing-library/svelte`'s `wrapper` option: `createQuery` throws without
	one, and component tests render without the root `+layout.svelte` that provides it. Retries are off, so a failing
	query settles at once; a test that acts on the cache itself hands its own `client` in through `wrapperProps`.
	A `member` additionally stands in for the session gate above the component, so a sidebar test can render just
	the sidebar.
-->
<script lang="ts" module>
	import { QueryClient } from '@tanstack/svelte-query';
	import type { Member } from '#lib/api/generated';

	/** A cache with retries off, as every component test wants it. */
	export function testQueryClient(): QueryClient {
		return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	}

	/** The signed-in member the test-support wrappers hand down when a test passes one. */
	export const member: Member = { id: 'm1', name: 'Ada Lovelace', picture_url: 'https://ids.example/a.png' };

	/** The same member without a photo, for the initial that takes the avatar's place. */
	export const memberWithoutPicture: Member = { id: 'm2', name: 'Grace Hopper' };
</script>

<script lang="ts">
	import { QueryClientProvider } from '@tanstack/svelte-query';
	import type { Snippet } from 'svelte';
	import { provideMember } from '#lib/session/session.svelte';

	let {
		children,
		client = testQueryClient(),
		member
	}: { children: Snippet; client?: QueryClient; member?: Member } = $props();

	// Stands in for the gate: the member this wrapper is rendered with, handed down as the same accessor the
	// gate hands down, so a component under it reads it the way it would under the real gate. With no member
	// in the props, the accessor answers none, which is exactly what standing under no gate reads as.
	provideMember(() => member);
</script>

<QueryClientProvider {client}>
	{@render children()}
</QueryClientProvider>
