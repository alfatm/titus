<!--
	A new property (offidia's `openNewPropMenu`): its name typed in the field, its type picked from the list with their
	marks; Enter takes the active type (Text first), ↑/↓ move among them. It is made as one edit, named by its type when
	the name is blank, after the property `after` (absent: last) and, in `view`, as the column right after it; a status
	starts with its three options in the member's language. Escape or a press outside makes nothing.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { DatabaseEdit } from '../edit';
	import { PROPERTY_TYPES } from '../types';
	import type { PropertyType, View } from '../types';
	import { statusNames, typeIcon, typeLabel } from './labels';
	import Picker from './Picker.svelte';

	let {
		edit,
		anchor,
		after,
		view,
		onmade,
		onclose
	}: {
		edit: DatabaseEdit;
		anchor: HTMLElement;
		/** The property (or `title`, in `view` alone) the new one goes after; absent: last. */
		after?: string;
		view?: View;
		onmade: (propId: string) => void;
		onclose: () => void;
	} = $props();

	let name = $state('');
	let closed = false;

	function shut(): void {
		if (closed) return;
		closed = true;
		onclose();
	}

	function pick(type: PropertyType): void {
		if (closed) return;
		const typed = name.trim();
		const made = edit.addProperty({
			type,
			name: typed === '' ? typeLabel(type) : typed,
			after: after === 'title' ? undefined : after,
			statusNames: statusNames()
		});
		if (made === null) return;
		if (view !== undefined) {
			const cols = view.columns.map((c) => c.prop);
			const last = cols[cols.length - 1] ?? null;
			edit.moveColumn(view.id, made, after ?? last);
		}
		onmade(made);
		shut();
	}
</script>

<Picker
	{anchor}
	label={m.db_prop_new()}
	placeholder={m.db_prop_name()}
	hint={m.db_prop_new_hint()}
	items={PROPERTY_TYPES}
	key={(type) => type}
	selected={() => false}
	multi={false}
	empty=""
	bind:query={name}
	{pick}
	close={shut}
>
	{#snippet row(type: PropertyType)}
		{@const Icon = typeIcon(type)}
		<Icon size={15} aria-hidden="true" /><span>{typeLabel(type)}</span>
	{/snippet}
</Picker>
