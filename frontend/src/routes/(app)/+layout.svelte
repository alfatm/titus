<!--
	The signed-in app: every page stands behind the session gate, and the gate stands in no page's way — the
	shell mounts only once the member is known, so no page ever asks who is watching.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import Shell from '#lib/shell/Shell.svelte';
	import SessionGate from '#lib/session/SessionGate.svelte';

	let { children }: { children: Snippet } = $props();
</script>

<SessionGate>
	<Shell>
		{@render children()}
	</Shell>
</SessionGate>
