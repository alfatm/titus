<!--
	The editor a cell's field takes, at the cell `anchor`: the field over the cell for a title, a text, a URL, an e-mail,
	a phone or a number; the option picker for a select, a multi-select or a status; the person picker; the relation
	picker; the date picker; the editor of a row's files.
	A checkbox has none (the owner ticks it), nor has a computed type. The owner mounts it while the cell is edited and
	stores what `ask.set` hands; `ondeleted` tells it of an option deleted from the picker, for its undo.
-->
<script lang="ts">
	import type { CellAsk } from './cell-ask';
	import CellInput from './CellInput.svelte';
	import DatePicker from './DatePicker.svelte';
	import FilesEditor from './FilesEditor.svelte';
	import OptionPicker from './OptionPicker.svelte';
	import PersonPicker from './PersonPicker.svelte';
	import RelationPicker from './RelationPicker.svelte';

	let {
		ask,
		anchor,
		ondeleted
	}: { ask: CellAsk; anchor: HTMLElement; ondeleted?: (name: string) => void } = $props();

	let input = $state<CellInput | undefined>(undefined);

	/** Whether the editor may be taken down with nothing typed lost; false: what stands is no value, and says so. */
	export function settle(): boolean {
		return input?.settle() !== false;
	}
</script>

{#if ask.field.type === 'title' || ask.field.type === 'text' || ask.field.type === 'url' || ask.field.type === 'email' || ask.field.type === 'phone' || ask.field.type === 'number'}
	<CellInput bind:this={input} {ask} {anchor} />
{:else if ask.field.type === 'select' || ask.field.type === 'multi_select' || ask.field.type === 'status'}
	<OptionPicker {ask} {anchor} {ondeleted} />
{:else if ask.field.type === 'person'}
	<PersonPicker {ask} {anchor} />
{:else if ask.field.type === 'relation'}
	<RelationPicker {ask} {anchor} />
{:else if ask.field.type === 'date'}
	<DatePicker {ask} {anchor} />
{:else if ask.field.type === 'files'}
	<FilesEditor {ask} {anchor} />
{/if}
