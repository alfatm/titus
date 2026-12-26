<!--
	A form built (D-067, offidia's `formBuild`): its title and description, then each question with its grip (dragged, or
	moved by ↑ and ↓ on it), its property's name (a press opens the property's menu), *Required*, × to stop asking it
	(the property stays), its words and its note, and its field drawn dead; *+ Add question* offers the properties not
	asked and a new one, whose menu then opens. Each change is one edit of the database (`DatabaseEdit`), one step of
	Ctrl+Z: a text when Enter is pressed or the focus leaves it.
-->
<script lang="ts">
	import { GripVertical, Plus, X } from '@lucide/svelte';
	import { tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import type { MenuEntry } from '#lib/ui/menu';
	import type { DatabaseEdit } from '../../edit';
	import { notAsked } from '../../form';
	import type { FormShape } from '../../form';
	import { fieldOf } from '../../types';
	import type { Database, Field, ReadWords } from '../../types';
	import type { Relations } from '../cell-ask';
	import { dragRow } from '../drag-order';
	import { fieldName, madeAs, typeIcon } from '../labels';
	import PropertyMenu from '../PropertyMenu.svelte';
	import FormField from './FormField.svelte';

	let {
		shape,
		titleHint,
		viewId,
		database,
		edit,
		words,
		members,
		relations = null,
		ondeleted
	}: {
		shape: FormShape;
		/** What an untitled form shows: the database's title. */
		titleHint: string;
		viewId: string;
		database: Database;
		edit: DatabaseEdit;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		relations?: Relations | null;
		ondeleted?: (name: string) => void;
	} = $props();

	const id = $props.id();
	let list = $state<HTMLElement | undefined>(undefined);
	let propMenu = $state<{ field: Field; anchor: HTMLElement } | null>(null);

	const rows = (): HTMLElement[] => [...(list?.querySelectorAll<HTMLElement>('[data-form-q]') ?? [])];
	const order = $derived(shape.questions.map((q) => q.field.id));

	/** A text of the form written when Enter is pressed or the focus leaves it, if it changed. */
	function onTextKey(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter' && !(event.currentTarget instanceof HTMLTextAreaElement && event.shiftKey)) {
			event.preventDefault();
			(event.currentTarget as HTMLElement).blur();
		}
	}

	/** Question `from` placed at index `to` among the others. */
	function place(from: number, to: number): void {
		const prop = order[from];
		if (prop === undefined) return;
		const others = order.filter((_, i) => i !== from);
		edit.moveQuestion(viewId, prop, to <= 0 ? null : (others[to - 1] ?? null));
	}

	async function onGripKey(event: KeyboardEvent, i: number): Promise<void> {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		event.preventDefault();
		const to = i + (event.key === 'ArrowUp' ? -1 : 1);
		if (to < 0 || to >= order.length) return;
		place(i, to);
		await tick();
		rows()[to]?.querySelector<HTMLElement>('.grip')?.focus();
	}

	/** The menu of property `prop` at its name, once both are drawn. */
	async function openPropMenu(prop: string): Promise<void> {
		propMenu = null;
		await tick();
		const field = fieldOf(database, prop);
		const anchor = list?.querySelector<HTMLElement>(`[data-form-q="${CSS.escape(prop)}"] .fm-qp`);
		if (field === undefined || anchor === null || anchor === undefined) return;
		anchor.scrollIntoView({ block: 'nearest' });
		propMenu = { field, anchor };
	}

	function openAdd(anchor: HTMLElement): void {
		const rest = notAsked(shape, database);
		const entries: MenuEntry[] = [];
		if (rest.length > 0) entries.push({ section: m.db_form_add_from() });
		for (const field of rest) {
			entries.push({ label: fieldName(field), icon: typeIcon(madeAs(field)), action: () => edit.addQuestion(viewId, field.id) });
		}
		entries.push({
			label: m.db_form_add_new(),
			icon: Plus,
			action: () => {
				const made = edit.newQuestion(viewId, 'text', m.db_form_new_question());
				if (made !== null) void openPropMenu(made);
			}
		});
		openMenu(anchor, entries);
	}
</script>

<div class="fm-card build" data-form-build>
	<input
		class="fm-title"
		type="text"
		spellcheck="false"
		maxlength="200"
		value={shape.title}
		placeholder={titleHint}
		aria-label={m.db_form_title()}
		onchange={(event) => edit.setFormText(viewId, 'title', event.currentTarget.value.trim())}
		onkeydown={onTextKey}
		data-form-title
	/>
	<textarea
		class="fm-desc"
		rows="1"
		maxlength="2000"
		value={shape.desc}
		placeholder={m.db_form_desc_hint()}
		aria-label={m.db_form_desc()}
		onchange={(event) => edit.setFormText(viewId, 'desc', event.currentTarget.value.trim())}
		onkeydown={onTextKey}
		data-form-desc
	></textarea>
	<div class="fm-qs" bind:this={list} role="list" aria-label={m.db_form_questions()}>
		{#each shape.questions as q, i (q.field.id)}
			{@const Icon = typeIcon(madeAs(q.field))}
			{@const name = fieldName(q.field)}
			{@const qid = `${id}-${q.field.id}`}
			<div class="fm-q" role="listitem" data-form-q={q.field.id}>
				<div class="fm-qh">
					<button
						type="button"
						class="ib grip"
						title={m.db_order_drag()}
						aria-label={m.db_form_move({ name })}
						aria-keyshortcuts="ArrowUp ArrowDown"
						onpointerdown={(event) => dragRow(event, i, rows, place)}
						onkeydown={(event) => void onGripKey(event, i)}><GripVertical size={14} aria-hidden="true" /></button
					>
					<button
						type="button"
						class="fm-qp"
						title={m.db_form_prop_menu()}
						aria-haspopup="dialog"
						onclick={(event) => (propMenu = { field: q.field, anchor: event.currentTarget })}
						data-form-prop><Icon size={13} aria-hidden="true" /><span>{name}</span></button
					>
					<span class="sp"></span>
					<label class="fm-req">
						<input type="checkbox" checked={q.required} onchange={(event) => edit.setQuestion(viewId, q.field.id, { required: event.currentTarget.checked })} data-form-required />
						{m.db_form_required()}
					</label>
					<button type="button" class="ib" title={m.db_form_remove()} aria-label={m.db_form_remove_named({ name })} onclick={() => edit.removeQuestion(viewId, q.field.id)} data-form-remove>
						<X size={14} aria-hidden="true" />
					</button>
				</div>
				<input
					class="fm-ql"
					type="text"
					spellcheck="false"
					maxlength="200"
					value={q.label}
					placeholder={name}
					aria-label={m.db_form_label({ name })}
					onchange={(event) => edit.setQuestion(viewId, q.field.id, { label: event.currentTarget.value.trim() })}
					onkeydown={onTextKey}
					data-form-label
				/>
				<input
					class="fm-qd"
					type="text"
					maxlength="2000"
					value={q.desc}
					placeholder={m.db_form_desc_hint()}
					aria-label={m.db_form_note({ name })}
					onchange={(event) => edit.setQuestion(viewId, q.field.id, { desc: event.currentTarget.value.trim() })}
					onkeydown={onTextKey}
					data-form-note
				/>
				<div class="fm-prev" aria-hidden="true" inert>
					<FormField field={q.field} answer={undefined} {words} {members} disabled labelId={`${qid}-p`} />
				</div>
			</div>
		{:else}
			<p class="db-empty">{m.db_form_no_questions_build()}</p>
		{/each}
	</div>
	<button type="button" class="fm-add" onclick={(event) => openAdd(event.currentTarget)} data-form-add>
		<Plus size={14} aria-hidden="true" /><span>{m.db_form_add()}</span>
	</button>
</div>

{#if propMenu !== null}
	<PropertyMenu
		{relations}
		{database}
		view={null}
		{words}
		field={propMenu.field}
		{edit}
		anchor={propMenu.anchor}
		{ondeleted}
		onclose={() => (propMenu = null)}
		onopen={(prop) => void openPropMenu(prop)}
	/>
{/if}

<style>
	/* offidia's form builder (db-view-form.css `.fm-card.build`, `.fm-q`, `.fm-qh`, `.fm-qp`, `.fm-ql`, `.fm-add`). */
	.fm-card {
		box-sizing: border-box;
		max-width: 640px;
		margin: 0 auto;
		padding: 22px 28px 26px;
		border: 1px solid var(--line);
		border-top: 6px solid var(--accent);
		border-radius: 10px;
		background: var(--bg);
	}

	.fm-title,
	.fm-desc,
	.fm-ql,
	.fm-qd {
		display: block;
		box-sizing: border-box;
		width: 100%;
		padding: 2px 0;
		border: 0;
		border-bottom: 1px solid transparent;
		outline: none;
		background: none;
		color: var(--fg);
		font: inherit;
	}

	.fm-title {
		margin: 0 0 4px;
		font-size: 26px;
		font-weight: 700;
		line-height: 1.3;
	}

	.fm-desc {
		margin: 0 0 8px;
		color: var(--muted);
		font-size: 15px;
		resize: vertical;
	}

	.fm-title:hover,
	.fm-desc:hover,
	.fm-ql:hover,
	.fm-qd:hover {
		border-bottom-color: var(--line);
	}

	.fm-title:focus,
	.fm-desc:focus,
	.fm-ql:focus,
	.fm-qd:focus {
		border-bottom-color: var(--accent);
	}

	.fm-q {
		margin: 10px 0;
		padding: 8px 12px 12px;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: var(--bg);
	}

	.fm-q:global(.dragging) {
		opacity: 0.5;
	}

	.fm-q:global(.drop-before) {
		box-shadow: 0 -2px 0 var(--accent);
	}

	.fm-q:global(.drop-after) {
		box-shadow: 0 2px 0 var(--accent);
	}

	.fm-qh {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 4px;
		color: var(--muted);
		font-size: 13px;
	}

	.sp {
		flex: 1;
	}

	.ib {
		display: grid;
		place-items: center;
		padding: 2px 4px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		cursor: pointer;
	}

	.ib:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.grip {
		cursor: grab;
		touch-action: none;
	}

	.ib:focus-visible,
	.fm-qp:focus-visible,
	.fm-add:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	.fm-qp {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
		padding: 1px 8px;
		border: 0;
		border-radius: 4px;
		background: var(--side);
		color: var(--muted);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.fm-qp span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.fm-qp:hover {
		background: var(--hover);
	}

	.fm-req {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		cursor: pointer;
	}

	.fm-req input {
		width: 15px;
		height: 15px;
		margin: 0;
		accent-color: var(--accent);
	}

	.fm-ql {
		font-size: 15px;
		font-weight: 600;
	}

	.fm-qd {
		color: var(--muted);
		font-size: 13px;
	}

	.fm-prev {
		margin-top: 2px;
		opacity: 0.55;
		pointer-events: none;
	}

	.fm-add {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		width: 100%;
		padding: 8px;
		border: 1px dashed var(--line);
		border-radius: 8px;
		background: none;
		color: var(--muted);
		font: inherit;
		cursor: pointer;
	}

	.fm-add:hover {
		background: var(--hover);
	}

	.db-empty {
		color: var(--faint);
	}
</style>
