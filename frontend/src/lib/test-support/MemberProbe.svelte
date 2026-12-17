<!--
	Test-only. What a component under the session gate reads back: the member, through `useMember()`. It is mounted,
	not written inline in a snippet, so it takes its context the way `Shell` does under the real gate.
-->
<script lang="ts">
	import { useMember } from '#lib/session/session.svelte';

	const session = useMember();
</script>

<p class="member-probe">{session.member?.name}</p>
