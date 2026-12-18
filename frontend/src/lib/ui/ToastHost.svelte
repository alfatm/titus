<!--
	@component
	The app's one toast (offidia's single `toastEl`, ui-dialog.js:22-31): it shows the queue
	`toast.svelte.ts` fills — one at a time, at the bottom edge — with the look `popups.css` gives
	it. The bounce that greets a message arriving over a live toast (offidia's `moBump`) is played
	here; `shortcut={null}` leaves F6 to the browser.
-->
<script lang="ts">
	import { Toast, ToastAction, ToastRegion, ToastTitle } from '@ui-sdk/svelte/toast';
	import { onDestroy, untrack } from 'svelte';
	import { toaster, toastBumps } from './toast.svelte';

	// offidia's `MO_POP` (motion.js:33,124): `moSpring(19, .74)` — the `--spring-pop` curve copied
	// from `theme.css`, run over the 442ms offidia takes it (ln 500 / (.74 × 19) seconds).
	const SPRING_POP =
		'linear(0,0.051,0.172,0.322,0.475,0.616,0.737,0.833,0.907,0.959,0.994,1.016,1.027,1.031,1.031,1.028,1.023,1.018,1.014,1.01,1.006,1.004,1.002,1.001,1)';

	// Bumps counted before this host mounted are not this host's to play.
	const mountedAt = untrack(() => toastBumps.count);

	$effect(() => {
		const count = toastBumps.count;
		if (count <= mountedAt) return; // the first word on screen does not bounce; it arrives
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return; // motion.js:20
		const toastEl = document.querySelector('[data-slot="toast"].toast');
		if (toastEl === null) return;
		toastEl.animate([{ scale: '0.96' }, { scale: '1' }], { duration: 442, easing: SPRING_POP });
	});

	// The SDK keeps a toast queued, its timer paused, when its region goes away: a sign-out would hand
	// the next member to sign in the last one's *Undo*. A toast does not outlive the shell it spoke in.
	onDestroy(() => toaster.dismiss());
</script>

<ToastRegion toaster={toaster} side="bottom" align="center" maxVisible={1} shortcut={null} class="toast-region">
	{#snippet children(toastData)}
		<Toast class="toast">
			<ToastTitle />
			{#if toastData.action !== undefined}
				<ToastAction class="toast-act" />
			{/if}
		</Toast>
	{/snippet}
</ToastRegion>
