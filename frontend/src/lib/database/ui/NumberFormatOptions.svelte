<!--
	The choices of a number's format inside its select: plain, with separators and percent, then the currencies under a
	heading of their own, each named in words with its sign as `locale` writes it (D-053).
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { CURRENCIES } from '../types';
	import { formatLabel } from './labels';

	let { locale }: { locale: string } = $props();
</script>

{#each ['plain', 'comma', 'percent'] as const as f (f)}
	<option value={f}>{formatLabel(f, locale)}</option>
{/each}
<optgroup label={m.db_format_currencies()}>
	{#each CURRENCIES as c (c)}
		<option value={c}>{formatLabel(c, locale)}</option>
	{/each}
</optgroup>
