<script lang="ts">
	import type { Snippet } from 'svelte';
	import { QueryClientProvider } from '@tanstack/svelte-query';
	import '../app.css';
	import { queryClient } from '#lib/api/query-client';
	import { getLocale } from '#lib/paraglide/runtime.js';

	let { children }: { children: Snippet } = $props();

	// The interface is in the language the browser asked for, so the document says which one it is. Nothing switches
	// the language in this build, so reading it once is the whole of it.
	document.documentElement.lang = getLocale();
</script>

<!-- Only what every page needs, the sign-in page included: the shell and the session gate belong to the
     `(app)` group, above. -->
<QueryClientProvider client={queryClient}>
	{@render children()}
</QueryClientProvider>
