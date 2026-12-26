<!--
	The prefix of a row number (D-058), in its property's menu: typed, then kept when Enter is pressed or the focus
	leaves the field, as `cleanPrefix` leaves it; empty shows the number alone. A line under it says what the prefix
	does and that a row's number never changes. Shows and asks only: the owner writes (`onset`).
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { PREFIX_MAX } from '../types';

	let { prefix, onset }: { prefix: string | undefined; onset: (prefix: string) => void } = $props();

	const hintId = $props.id();
	let dirty = false;

	function commit(event: { currentTarget: HTMLInputElement }): void {
		if (!dirty) return;
		dirty = false;
		onset(event.currentTarget.value);
	}

	function onkeydown(event: KeyboardEvent & { currentTarget: HTMLInputElement }): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			commit(event);
		}
	}
</script>

<label class="row">
	<span class="lb">{m.db_prop_prefix()}</span>
	<input
		class="pre"
		type="text"
		spellcheck="false"
		maxlength={PREFIX_MAX}
		value={prefix ?? ''}
		placeholder={m.db_prop_prefix_none()}
		aria-describedby={hintId}
		oninput={() => (dirty = true)}
		{onkeydown}
		onblur={commit}
	/>
</label>
<p class="hint" id={hintId}>{m.db_prop_prefix_hint()}</p>

<style>
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 30px;
		padding: 2px 6px;
	}

	.lb {
		flex: 1;
	}

	.pre {
		width: 110px;
		font: inherit;
		font-size: 13px;
		min-height: 26px;
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
	}

	.pre:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.hint {
		margin: 0;
		padding: 2px 6px 6px;
		font-size: 12px;
		color: var(--faint);
	}
</style>
