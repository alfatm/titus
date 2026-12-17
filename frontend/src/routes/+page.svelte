<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
</script>

<!-- offidia's reading column, holding the one line this workspace has: no page exists yet, so there is nothing to
     open. The tree and the page that opens from it come with the API. -->
<article class="page">
	<p class="empty">{m.shell_pages_empty()}</p>
</article>

<style>
	.page {
		max-width: 780px;
		margin: 0 auto;
		padding: 64px 72px;
	}

	/* offidia's empty state: the tone of a line that names nothing to click, centred in the column it belongs to. */
	.empty {
		padding: 16px 8px;
		color: var(--faint);
		font-size: 13.5px;
		text-align: center;
		line-height: 1.6;
	}
</style>
