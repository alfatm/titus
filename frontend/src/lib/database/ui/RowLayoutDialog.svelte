<!--
	*Layout* of a database's rows' pages (D-070), from a row's page and from the database's settings: the properties by
	group, the pinned (with how many of fifteen), the first group and each section; each property dragged by its grip
	or moved by ↑ and ↓ on it, within its group and past its edge into the next; each one's *Always show*, *Hide when
	empty* or *Always hide*; sections added, named, moved among themselves with their properties by their grip or by ↑
	and ↓ on it, and deleted (the owner offers the deletion's *Undo*); the four switches. Each change is written at once, one step of the database's undo, which Ctrl+Z and Ctrl+Shift+Z here take
	back and make again (`undo`), a field being typed in keeping the browser's own. Escape, a press beside it and *Done*
	close it. The owner shows it only while the database may be changed.
-->
<script lang="ts">
	import { GripVertical, Plus, Trash2 } from '@lucide/svelte';
	import { tick } from 'svelte';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';

	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/ui/toast.svelte';
	import type { DatabaseEdit } from '../edit';
	import { FIRST, PIN, PINS_MAX, SECTIONS_MAX, groupsOf, hideOf, layoutStep } from '../row-layout';
	import type { Hide, RowLayout, Switch } from '../row-layout';
	import type { Database, Property } from '../types';
	import { dragRow } from './drag-order';
	import { fieldName, madeAs, typeIcon } from './labels';

	let {
		database,
		layout,
		edit,
		undo = null,
		ondeleted,
		onclose
	}: {
		database: Database;
		layout: RowLayout;
		edit: DatabaseEdit;
		/** The database's undo: what Ctrl+Z here takes back. */
		undo?: { undo(): unknown; redo(): unknown } | null;
		/** A section was deleted, under this name: the owner may offer its undo. */
		ondeleted?: (name: string) => void;
		onclose: () => void;
	} = $props();

	let open = $state(true);
	let closed = false;
	let listEl = $state<HTMLDivElement | undefined>(undefined);
	let bodyEl = $state<HTMLDivElement | null | undefined>(undefined);

	$effect(() => {
		if (open || closed) return;
		closed = true;
		onclose();
	});

	const groups = $derived(groupsOf(layout, database.properties));
	const pinned = $derived(groups[0].fields.length);

	const SHOWN: ReadonlyArray<{ value: Hide | ''; label: () => string }> = [
		{ value: '', label: m.db_rl_show_always },
		{ value: 'empty', label: m.db_rl_hide_empty },
		{ value: 'always', label: m.db_rl_hide_always }
	];

	const SWITCH_WORDS: ReadonlyArray<{ which: Switch; label: () => string }> = [
		{ which: 'pinNames', label: m.db_rl_pin_names },
		{ which: 'icons', label: m.db_rl_icons },
		{ which: 'side', label: m.db_rl_side },
		{ which: 'wide', label: m.db_rl_wide }
	];

	function sectionName(name: string): string {
		return name.trim() === '' ? m.db_rl_section_new() : name;
	}

	/** Property `id` placed at `to` in `group`; past the pinned's limit it is said, and nothing moves. */
	function place(id: string, group: string, to: number): void {
		const full = group === PIN && pinned >= PINS_MAX && !groups[0].fields.some((f) => f.id === id);
		if (full) {
			toast(m.db_rl_pins_full({ max: PINS_MAX }));
			return;
		}
		edit.placeOnRowPage(id, group, to);
	}

	/** What last held the focus here: a grip, a property's or a section's, by what finds it again; another control
	 * (null); nothing yet (undefined). */
	let held: string | null | undefined;

	function onFocusin(event: FocusEvent): void {
		const target = event.target instanceof HTMLElement ? event.target : null;
		const prop = target?.dataset.rlGrip;
		const section = target?.dataset.rlSectionGrip;
		if (prop !== undefined) held = `[data-rl-grip="${CSS.escape(prop)}"]`;
		else if (section !== undefined) held = `[data-rl-section-grip="${CSS.escape(section)}"]`;
		else held = null;
	}

	// A property drawn anew in another group, a section moved, or a section gone, takes the focused control with it, and
	// the keys then go past the dialog: the grip takes the focus back where it is now, or else the dialog's body does.
	$effect(() => {
		void groups;
		if (held === undefined || bodyEl === undefined || bodyEl === null) return;
		if (document.activeElement !== null && document.activeElement !== document.body) return;
		const grip = held === null ? null : bodyEl.querySelector<HTMLElement>(held);
		if (grip === null) bodyEl.focus({ preventScroll: true });
		else grip.focus();
	});

	/** Section `id` one step up (-1) or down (1) among the sections, its properties with it; nothing past the ends. */
	function sectionKeys(event: KeyboardEvent, id: string): void {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
		event.preventDefault();
		const ids = layout.sections.map((s) => s.id);
		const at = ids.indexOf(id);
		if (at < 0) return;
		if (event.key === 'ArrowUp' && at > 0) edit.moveSection(id, at >= 2 ? ids[at - 2] : null);
		if (event.key === 'ArrowDown' && at < ids.length - 1) edit.moveSection(id, ids[at + 1]);
	}

	function startSectionDrag(event: PointerEvent, id: string): void {
		const ids = layout.sections.map((s) => s.id);
		const from = ids.indexOf(id);
		if (from < 0) return;
		const blocks = (): HTMLElement[] => ids.flatMap((sid) => listEl?.querySelector<HTMLElement>(`[data-rl-group="${CSS.escape(sid)}"]`) ?? []);
		dragRow(event, from, blocks, (_from, to) => {
			const others = ids.filter((sid) => sid !== id);
			edit.moveSection(id, to > 0 ? others[to - 1] : null);
		});
	}

	function gripKeys(event: KeyboardEvent, id: string): void {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
		event.preventDefault();
		const step = layoutStep(layout, database.properties, id, event.key === 'ArrowUp' ? -1 : 1);
		if (step === null) {
			if (event.key === 'ArrowUp' && groups[0].fields.length >= PINS_MAX && groups[1].fields[0]?.id === id) toast(m.db_rl_pins_full({ max: PINS_MAX }));
			return;
		}
		place(id, step.group, step.to);
	}

	/** What the rows of the list are, in the order drawn: a group's head, or a property in its group. */
	type Item = { head: string } | { prop: string; group: string };

	function items(): Item[] {
		return groups.flatMap((g): Item[] => [{ head: g.id }, ...g.fields.map((f) => ({ prop: f.id, group: g.id }))]);
	}

	function rows(): HTMLElement[] {
		return [...(listEl?.querySelectorAll<HTMLElement>('[data-rl-head], [data-rl-prop]') ?? [])];
	}

	function startDrag(event: PointerEvent, id: string): void {
		const all = items();
		const from = all.findIndex((one) => 'prop' in one && one.prop === id);
		if (from < 0) return;
		dragRow(event, from, rows, (_from, to) => {
			const others = all.filter((_, i) => i !== from);
			const before = others[to - 1];
			if (before === undefined) {
				place(id, PIN, 0);
				return;
			}
			if ('head' in before) {
				place(id, before.head, 0);
				return;
			}
			const group = groups.find((g) => g.id === before.group);
			const at = group?.fields.filter((f) => f.id !== id).findIndex((f) => f.id === before.prop) ?? -1;
			place(id, before.group, at + 1);
		});
	}

	function setShown(id: string, value: string): void {
		const hide = value === 'empty' || value === 'always' ? value : null;
		edit.setRowHide(id, hide);
	}

	async function addSection(): Promise<void> {
		const made = edit.addSection(m.db_rl_section_new());
		if (made === null) {
			toast(m.db_rl_sections_full({ max: SECTIONS_MAX }));
			return;
		}
		await tick();
		const input = listEl?.querySelector<HTMLInputElement>(`[data-rl-section-name="${CSS.escape(made)}"]`);
		input?.focus();
		input?.select();
	}

	function deleteSection(id: string, name: string): void {
		if (edit.deleteSection(id)) ondeleted?.(sectionName(name));
	}

	/** Whether `target` takes typing: there the browser's own undo stands. */
	function typing(target: EventTarget | null): boolean {
		return target instanceof HTMLInputElement && target.type === 'text';
	}

	function onKeydown(event: KeyboardEvent): void {
		if (undo === null || event.isComposing || event.defaultPrevented || typing(event.target)) return;
		if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
		const key = event.key.toLowerCase();
		if (key !== 'z' && key !== 'y') return;
		event.preventDefault();
		if (key === 'y' || event.shiftKey) undo.redo();
		else undo.undo();
	}
</script>

{#snippet propRow(field: Property)}
	{@const Icon = typeIcon(madeAs(field))}
	{@const name = fieldName(field)}
	<div class="prop" data-rl-prop={field.id}>
		<button
			type="button"
			class="grip"
			aria-label={m.db_rl_move({ name })}
			title={m.db_rl_move({ name })}
			onpointerdown={(event) => startDrag(event, field.id)}
			onkeydown={(event) => gripKeys(event, field.id)}
			data-rl-grip={field.id}><GripVertical size={14} aria-hidden="true" /></button
		>
		<Icon size={14} aria-hidden="true" />
		<span class="pn" title={name}>{name}</span>
		<select aria-label={m.db_rl_shown({ name })} value={hideOf(layout, field.id) ?? ''} onchange={(event) => setShown(field.id, event.currentTarget.value)} data-rl-shown={field.id}>
			{#each SHOWN as one (one.value)}
				<option value={one.value}>{one.label()}</option>
			{/each}
		</select>
	</div>
{/snippet}

<Dialog bind:open modal>
	<DialogBackdrop class="row-layout-back" />
	<DialogContent class="row-layout" aria-label={m.db_rl_title()} data-row-layout>
		<!-- svelte-ignore a11y_no_static_element_interactions: the database's undo keys over the dialog; every control keeps its own keys -->
		<div class="body" tabindex="-1" onkeydown={onKeydown} onfocusin={onFocusin} bind:this={bodyEl}>
			<h2>{m.db_rl_title()}</h2>
			<p class="note">{m.db_rl_undo_hint()}</p>
			<div class="groups" bind:this={listEl}>
				{#each groups as group (group.id)}
					<div class="group" data-rl-group={group.id}>
						{#if group.id === PIN}
							<h3 data-rl-head>{m.db_rl_pinned({ n: pinned, max: PINS_MAX })}</h3>
							{#if group.fields.length === 0}<p class="note">{m.db_rl_pinned_none()}</p>{/if}
						{:else if group.id === FIRST}
							<h3 data-rl-head>{m.db_rl_first()}</h3>
						{:else if group.section !== undefined}
							{@const section = group.section}
							<div class="sec-hd" data-rl-head>
								<button
									type="button"
									class="grip"
									aria-label={m.db_rl_section_move({ name: sectionName(section.name) })}
									title={m.db_rl_section_move({ name: sectionName(section.name) })}
									onpointerdown={(event) => startSectionDrag(event, section.id)}
									onkeydown={(event) => sectionKeys(event, section.id)}
									data-rl-section-grip={section.id}><GripVertical size={14} aria-hidden="true" /></button
								>
								<input
									type="text"
									value={section.name}
									placeholder={m.db_rl_section_new()}
									aria-label={m.db_rl_section_name()}
									onchange={(event) => edit.renameSection(section.id, event.currentTarget.value.trim())}
									onkeydown={(event) => {
										if (event.key === 'Enter' && !event.isComposing) event.currentTarget.blur();
									}}
									data-rl-section-name={section.id}
								/>
								<button
									type="button"
									class="ic"
									aria-label={m.db_rl_section_delete({ name: sectionName(section.name) })}
									title={m.db_rl_section_delete({ name: sectionName(section.name) })}
									onclick={() => deleteSection(section.id, section.name)}
									data-rl-section-delete={section.id}><Trash2 size={14} aria-hidden="true" /></button
								>
							</div>
							{#if group.fields.length === 0}<p class="note">{m.db_rl_section_empty()}</p>{/if}
						{/if}
						{#each group.fields as field (field.id)}{@render propRow(field)}{/each}
					</div>
				{/each}
			</div>
			<button type="button" class="wide" disabled={layout.sections.length >= SECTIONS_MAX} onclick={() => void addSection()} data-rl-section-add>
				<Plus size={14} aria-hidden="true" /><span>{m.db_rl_section_add()}</span>
			</button>
			<fieldset class="switches">
				<legend>{m.db_rl_switches()}</legend>
				{#each SWITCH_WORDS as one (one.which)}
					<label>
						<input type="checkbox" checked={layout[one.which]} onchange={(event) => edit.setRowSwitch(one.which, event.currentTarget.checked)} data-rl-switch={one.which} />
						<span>{one.label()}</span>
					</label>
				{/each}
			</fieldset>
			<div class="buttons">
				<button type="button" onclick={() => (open = false)} data-rl-close>{m.db_rl_close()}</button>
			</div>
		</div>
	</DialogContent>
</Dialog>

<style>
	/* The look of the app's other dialogs (`CsvIntoDatabase.svelte`); the rows as offidia's `.rlay`. */
	:global(.row-layout-back[data-slot='dialog-backdrop']) {
		position: fixed;
		inset: 0;
		z-index: 80;
		background: rgba(15, 15, 15, 0.45);
	}
	:global(.row-layout[data-slot='dialog-content']) {
		position: fixed;
		top: 8vh;
		left: 50%;
		transform: translateX(-50%);
		z-index: 81;
		width: min(460px, calc(100% - 32px));
		max-height: 84vh;
		overflow: auto;
		background: var(--bg);
		color: var(--fg);
		border-radius: 12px;
		box-shadow: var(--shadow);
		padding: 18px 20px;
		font-size: 14px;
	}
	:global(.row-layout .body) {
		outline: none;
	}
	:global(.row-layout h2) {
		font-size: 18px;
		font-weight: 600;
	}
	:global(.row-layout h3) {
		margin: 12px 4px 2px;
		font-size: 12px;
		font-weight: 600;
		color: var(--muted);
	}
	:global(.row-layout .note) {
		margin: 4px 4px 0;
		color: var(--faint);
		font-size: 13px;
	}
	:global(.row-layout .prop) {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 2px 4px;
		min-width: 0;
		border-radius: 4px;
	}
	:global(.row-layout .prop.dragging),
	:global(.row-layout .group.dragging) {
		opacity: 0.5;
	}
	:global(.row-layout .drop-before) {
		box-shadow: 0 -2px 0 var(--accent);
	}
	:global(.row-layout .drop-after) {
		box-shadow: 0 2px 0 var(--accent);
	}
	:global(.row-layout .prop > svg) {
		flex: none;
		color: var(--muted);
	}
	:global(.row-layout .pn) {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	:global(.row-layout select),
	:global(.row-layout input[type='text']) {
		font: inherit;
		font-size: 13px;
		color: var(--fg);
		background: var(--bg);
		border: 1px solid var(--border, rgba(55, 53, 47, 0.16));
		border-radius: 5px;
		padding: 3px 6px;
	}
	:global(.row-layout select) {
		max-width: 150px;
	}
	:global(.row-layout .sec-hd) {
		display: flex;
		align-items: center;
		gap: 4px;
		margin: 12px 4px 2px;
	}
	:global(.row-layout .sec-hd input) {
		flex: 1;
		min-width: 0;
		font-weight: 600;
	}
	:global(.row-layout .grip),
	:global(.row-layout .ic) {
		display: inline-grid;
		place-items: center;
		width: 24px;
		height: 24px;
		flex: none;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		cursor: pointer;
	}
	:global(.row-layout .grip) {
		cursor: grab;
		touch-action: none;
	}
	:global(.row-layout .grip:hover),
	:global(.row-layout .ic:hover) {
		background: var(--hover);
		color: var(--fg);
	}
	:global(.row-layout .wide) {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		margin-top: 8px;
		padding: 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		font: inherit;
		cursor: pointer;
	}
	:global(.row-layout .wide:hover) {
		background: var(--hover);
	}
	:global(.row-layout .wide:disabled) {
		cursor: default;
		opacity: 0.5;
	}
	:global(.row-layout .switches) {
		margin: 12px 0 0;
		padding: 0;
		border: 0;
	}
	:global(.row-layout .switches legend) {
		margin: 0 4px 2px;
		font-size: 12px;
		font-weight: 600;
		color: var(--muted);
	}
	:global(.row-layout .switches label) {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 4px;
	}
	:global(.row-layout .buttons) {
		display: flex;
		justify-content: flex-end;
		margin-top: 12px;
	}
	:global(.row-layout .buttons button) {
		padding: 5px 12px;
		border: 0;
		border-radius: 5px;
		background: var(--hover);
		color: var(--fg);
		font: inherit;
		cursor: pointer;
	}
	:global(.row-layout button:focus-visible),
	:global(.row-layout select:focus-visible),
	:global(.row-layout input:focus-visible) {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
</style>
