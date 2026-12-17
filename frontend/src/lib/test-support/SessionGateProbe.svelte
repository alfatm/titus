<!--
	Test-only. The session gate with a mounted child, the way `(app)/+layout.svelte` gives it one: the child reads
	its member back through `useMember()`, so one render answers both "did the children render" and "who did the
	gate hand down".
-->
<script lang="ts">
	import MemberProbe from './MemberProbe.svelte';
	import SessionGate from '#lib/session/SessionGate.svelte';
</script>

<SessionGate>
	<MemberProbe />
</SessionGate>
