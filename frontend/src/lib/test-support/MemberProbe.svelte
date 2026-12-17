<!--
	Test-only. What a component under the session gate reads back: the member, through `getMember()`. It is mounted,
	not written inline in a snippet, so it takes its context the way `Shell` does under the real gate.
-->
<script lang="ts">
	import { getMember } from '#lib/session/session.svelte';
</script>

<p class="member-probe">{getMember().name}</p>
