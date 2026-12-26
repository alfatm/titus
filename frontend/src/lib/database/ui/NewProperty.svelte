<!--
	A new property (offidia's `openNewPropMenu`): its name typed in the field, its type picked from the list with their
	marks; Enter takes the active type (Text first), ↑/↓ move among them. It is made as one edit, named by its type when
	the name is blank, after the property `after` (absent: last) and, in `view`, as the column right after it; a status
	starts with its three options in the member's language. Escape or a press outside makes nothing.

	*Relation* (offered when the owner reads related databases, `relations`) asks next which database it names: every one
	of the tree, found by title or path, this one first as *This database*. Then a panel names it (after that database,
	unless a name was typed) and offers *Show on the other database* with its name there (this database's). The relation
	is made first; its other side is made once that database's document is here, and when it is refused or locked the
	relation stands alone and a toast says so (D-055). Escape on the panel goes back to the databases.

	*Formula* is made at once, with no text; the owner opens its editor, told by `onmade` what was made (D-057). So is
	*Rollup*, with nothing chosen; the owner opens its menu on its three choices (D-061).
-->
<script lang="ts">
	import { ArrowUpRight } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { toast } from '#lib/ui/toast.svelte';
	import type { DatabaseEdit } from '../edit';
	import { MENU_TYPES } from '../types';
	import type { PropertyType, View } from '../types';
	import type { RelatedTarget, Relations } from './cell-ask';
	import { typeIcon, typeLabel } from './labels';
	import { statusNames } from './status-names';
	import Picker from './Picker.svelte';

	let {
		edit,
		anchor,
		after,
		view,
		relations = null,
		onmade,
		onclose
	}: {
		edit: DatabaseEdit;
		anchor: HTMLElement;
		/** The property (or `title`, in `view` alone) the new one goes after; absent: last. */
		after?: string;
		view?: View;
		/** The related databases, read by the owner: *Relation* is offered with them. */
		relations?: Relations | null;
		/** A property was made, of `type`: the owner may go on to it (a formula's editor). */
		onmade: (propId: string, type: PropertyType) => void;
		onclose: () => void;
	} = $props();

	let name = $state('');
	let closed = false;

	/** The step: the types, the databases a relation may name, or the panel of the one picked. */
	let step = $state<'type' | 'target' | 'form'>('type');
	/** The name typed before *Relation* was picked. */
	let typed = '';
	let target = $state<RelatedTarget | null>(null);
	let relName = $state('');
	let showOther = $state(false);
	let otherName = $state('');

	const types = $derived<readonly PropertyType[]>(relations === null ? MENU_TYPES : [...MENU_TYPES, 'relation']);
	const databases = $derived(relations?.databases());
	const found = $derived.by(() => {
		const all = databases ?? [];
		const q = name.trim().toLocaleLowerCase();
		if (q === '') return all;
		return all.filter((one) => one.title.toLocaleLowerCase().includes(q) || one.path.toLocaleLowerCase().includes(q));
	});

	function shut(): void {
		if (closed) return;
		closed = true;
		onclose();
	}

	/** Put the new property `made` where `after` and `view` say. */
	function place(made: string): void {
		if (view === undefined) return;
		const cols = view.columns.map((c) => c.prop);
		const last = cols[cols.length - 1] ?? null;
		edit.moveColumn(view.id, made, after ?? last);
	}

	function pick(type: PropertyType): void {
		if (closed) return;
		if (type === 'relation') {
			typed = name.trim();
			name = '';
			step = 'target';
			return;
		}
		const typedName = name.trim();
		const made = edit.addProperty({
			type,
			name: typedName === '' ? typeLabel(type) : typedName,
			after: after === 'title' ? undefined : after,
			statusNames: statusNames()
		});
		if (made === null) return;
		place(made);
		onmade(made, type);
		shut();
	}

	/** The database picked: the panel names the relation after it. */
	function pickTarget(one: RelatedTarget): void {
		target = one;
		relName = typed === '' ? one.title : typed;
		const self = databases?.find((db) => db.id === relations?.self);
		otherName = self?.title ?? '';
		showOther = false;
		step = 'form';
	}

	function make(): void {
		const to = target;
		const rel = relations;
		if (closed || to === null || rel === null) return;
		const made = edit.addRelation({ target: to.id, name: relName.trim() === '' ? to.title : relName.trim(), after: after === 'title' ? undefined : after });
		if (made === null) return;
		place(made);
		if (showOther) {
			const there = otherName.trim() === '' ? typeLabel('relation') : otherName.trim();
			void rel.showOther(to.id, made, there).then((done) => {
				if (done === 'made') return;
				toast(done === 'locked' ? m.db_relation_other_locked({ db: to.title }) : m.db_relation_other_refused({ db: to.title }));
			});
		}
		onmade(made, 'relation');
		shut();
	}

	function onFormKey(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type === 'text') {
			event.preventDefault();
			make();
		}
	}

	/** The panel's first field takes the focus once drawn. */
	function focusFirst(el: HTMLInputElement): void {
		queueMicrotask(() => el.focus());
	}

	const isThis = (one: RelatedTarget): boolean => one.id === relations?.self;
</script>

{#if step === 'type'}
	<Picker
		{anchor}
		label={m.db_prop_new()}
		placeholder={m.db_prop_name()}
		hint={m.db_prop_new_hint()}
		items={types}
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
{:else}
	<Picker
		{anchor}
		label={m.db_relation_new()}
		placeholder={m.db_relation_find_db()}
		hint={m.db_relation_pick_db()}
		items={found}
		key={(one) => one.id}
		selected={() => false}
		multi={false}
		empty={databases === undefined ? m.db_relation_reading() : m.db_relation_no_db()}
		bind:query={name}
		pick={pickTarget}
		close={shut}
		back={() => (step = 'target')}
		panel={step === 'form' ? form : undefined}
	>
		{#snippet row(one: RelatedTarget)}
			{#if one.icon !== null}<span class="ic"><IconMark value={one.icon} /></span>{:else}<ArrowUpRight size={15} aria-hidden="true" />{/if}
			<span class="db">
				<span class="dt">{isThis(one) ? m.db_relation_this() : one.title}</span>
				{#if one.path !== ''}<span class="dp">{one.path}</span>{/if}
			</span>
		{/snippet}
	</Picker>
{/if}

{#snippet form()}
	<!-- svelte-ignore a11y_no_static_element_interactions: Enter in its fields makes the relation -->
	<div class="rf" data-relation-form onkeydown={onFormKey}>
		<p class="to">{m.db_relation_to({ db: target === null ? '' : isThis(target) ? m.db_relation_this() : target.title })}</p>
		<label class="fl">
			<span>{m.db_prop_name()}</span>
			<input type="text" bind:value={relName} use:focusFirst data-relation-name />
		</label>
		<label class="ck">
			<input type="checkbox" bind:checked={showOther} data-relation-other />
			<span>{m.db_relation_show_other()}</span>
		</label>
		{#if showOther}
			<label class="fl">
				<span>{m.db_relation_other_name({ db: target === null ? '' : target.title })}</span>
				<input type="text" bind:value={otherName} data-relation-other-name />
			</label>
		{/if}
		<button type="button" class="go" onclick={make} data-relation-make>{m.db_relation_make()}</button>
	</div>
{/snippet}

<style>
	.ic {
		display: inline-flex;
		flex: none;
	}

	.db {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.dt,
	.dp {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.dp {
		font-size: 12px;
		color: var(--faint);
	}

	.rf {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 4px;
	}

	.to {
		margin: 0;
		font-weight: 600;
	}

	.fl {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 13px;
		color: var(--muted);
	}

	.fl input {
		font: inherit;
		font-size: 14px;
		padding: 5px 8px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--bg);
		color: var(--fg);
		outline: none;
	}

	.fl input:focus-visible {
		border-color: var(--accent);
	}

	.ck {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.go {
		align-self: flex-end;
		border: 0;
		border-radius: 6px;
		padding: 5px 12px;
		background: var(--accent);
		color: #fff;
		font: inherit;
		cursor: pointer;
	}

	.go:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
</style>
