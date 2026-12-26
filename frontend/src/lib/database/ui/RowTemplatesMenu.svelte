<!--
	@component
	The list beside *New* (offidia's `openTemplateMenu`, D-060): *New from template* over the database's row templates, each
	with its icon, its name and *Default* on the default, a press making a row from it; its ⋯ for what is done with it;
	then *Empty row*, and *New template*. With none, offidia's sentence. While the list is read a quiet line says so; a
	read that failed says it cannot be shown. Under the database's lock no template is made here.

	A menu as the app's menus are: its rows are `menuitem`s, ↑ and ↓ walk them and wrap, Home and End go to the ends,
	Escape closes, the first row takes the focus as it opens. It only shows and asks: the owner makes, reads and acts.
-->
<script lang="ts">
	import { FileText, LayoutTemplate, Plus } from '@lucide/svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';
	import { tick } from 'svelte';

	import type { Page } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { templateName } from './row-template-acts';

	let {
		anchor,
		templates,
		failed = false,
		defaultId,
		locked,
		onpick,
		onempty,
		onnew,
		onmore,
		onclose
	}: {
		anchor: HTMLElement;
		/** The templates that stand, in the order made; undefined while they are read. */
		templates: readonly Page[] | undefined;
		/** The last read failed. */
		failed?: boolean;
		/** The default that stands, or none. */
		defaultId: string | null;
		/** The database is locked: no template is made here. */
		locked: boolean;
		/** A row from this template. */
		onpick: (template: Page) => void;
		/** *Empty row*. */
		onempty: () => void;
		/** *New template*. */
		onnew: () => void;
		/** A template's ⋯, at where its button stood: the list closes first. */
		onmore: (template: Page, at: DOMRectReadOnly) => void;
		onclose: () => void;
	} = $props();

	let box = $state<HTMLDivElement | undefined>(undefined);
	let closed = false;

	function shut(): void {
		if (closed) return;
		closed = true;
		onclose();
	}

	/** Do `act` once the list is closed. */
	function then(act: () => void): void {
		shut();
		act();
	}

	const items = (): HTMLElement[] => [...(box?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

	// The first row takes the focus as the list opens, and again when the read answers and rows come.
	let focused = false;
	$effect(() => {
		void templates;
		if (focused || box === undefined) return;
		void tick().then(() => {
			const first = items()[0];
			if (first === undefined || focused) return;
			focused = true;
			first.focus();
		});
	});

	function onkeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
		const all = items();
		const at = all.indexOf(document.activeElement as HTMLElement);
		let to: number;
		if (event.key === 'ArrowDown') to = at < 0 ? 0 : (at + 1) % all.length;
		else if (event.key === 'ArrowUp') to = at < 0 ? all.length - 1 : (at - 1 + all.length) % all.length;
		else if (event.key === 'Home') to = 0;
		else if (event.key === 'End') to = all.length - 1;
		else return;
		event.preventDefault();
		all[to]?.focus();
	}

	function more(template: Page, button: HTMLElement): void {
		const at = button.getBoundingClientRect();
		then(() => onmore(template, at));
	}
</script>

<Popover
	bind:open={() => true, () => {}}
	onOpenChange={(next) => {
		if (!next) shut();
	}}
>
	<PopoverContent class="db-pop" {anchor} side="bottom" align="end" sideOffset={4} aria-label={m.db_tpl_list()}>
		<!-- svelte-ignore a11y_interactive_supports_focus: the menu itself takes no focus; its rows do, walked by the arrows. -->
		<div class="tpop" role="menu" aria-label={m.db_tpl_list()} tabindex="-1" bind:this={box} {onkeydown} data-row-templates>
			<div class="sec" role="presentation">{m.db_tpl_new_from()}</div>
			{#if templates === undefined}
				<p class="faint pad" role="status">{failed ? m.db_tpl_read_failed() : m.db_tpl_reading()}</p>
			{:else if templates.length === 0}
				<p class="faint pad" data-row-templates-none>{m.db_tpl_none()}</p>
			{:else}
				{#each templates as template (template.id)}
					{@const isDefault = template.id === defaultId}
					<div class="row" role="presentation">
						<button type="button" class="pb grow" role="menuitem" onclick={() => then(() => onpick(template))} data-template-pick={template.id}>
							<span class="ic">
								{#if drawableIcon(template.icon) !== null}<IconMark value={template.icon} />{:else}<LayoutTemplate size={14} aria-hidden="true" />{/if}
							</span>
							<span class="tn">{templateName(template)}</span>
							{#if isDefault}<span class="pill" data-template-default>{m.db_tpl_default()}</span>{/if}
						</button>
						<button
							type="button"
							class="pb x"
							role="menuitem"
							aria-haspopup="menu"
							title={m.db_tpl_actions({ name: templateName(template) })}
							aria-label={m.db_tpl_actions({ name: templateName(template) })}
							onclick={(event) => more(template, event.currentTarget)}
							data-template-more={template.id}>⋯</button
						>
					</div>
				{/each}
			{/if}
			<div class="acts" role="presentation">
				<button type="button" class="pb" role="menuitem" onclick={() => then(onempty)} data-template-empty>
					<FileText size={14} aria-hidden="true" />{m.db_tpl_empty_row()}
				</button>
				{#if !locked}
					<button type="button" class="pb" role="menuitem" onclick={() => then(onnew)} data-template-new>
						<Plus size={14} aria-hidden="true" />{m.db_tpl_new()}
					</button>
				{/if}
			</div>
		</div>
	</PopoverContent>
</Popover>

<style>
	/* offidia's `.tpop` (db-linked-templates-csv.css) in a database popover (db-popovers.css `.dbpop`). */
	.tpop {
		display: flex;
		flex-direction: column;
		gap: 1px;
		width: min(280px, calc(100vw - 16px));
		max-height: min(70vh, 480px);
		overflow: auto;
		padding: 6px;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		font-size: 14px;
		outline: none;
	}

	.sec {
		padding: 4px 8px 2px;
		color: var(--faint);
		font-size: 12px;
		font-weight: 500;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 2px;
	}

	.pb {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px 8px;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.pb:hover,
	.pb:focus-visible {
		background: var(--hover);
		outline: none;
	}

	.grow {
		flex: 1;
		min-width: 0;
	}

	.x {
		flex: none;
		color: var(--muted);
	}

	.ic {
		display: grid;
		flex: none;
		place-items: center;
		width: 18px;
		color: var(--muted);
	}

	.tn {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.pill {
		flex: none;
		margin-left: auto;
		padding: 0 6px;
		border-radius: 3px;
		background: var(--sel);
		color: var(--fg);
		font-size: 12px;
		line-height: 18px;
	}

	.faint {
		color: var(--faint);
		font-size: 13px;
	}

	.pad {
		margin: 0;
		padding: 6px 8px;
		line-height: 1.5;
	}

	.acts {
		display: flex;
		flex-direction: column;
		gap: 1px;
		margin-top: 4px;
		padding-top: 4px;
		border-top: 1px solid var(--line);
	}

	.acts .pb {
		color: var(--muted);
	}
</style>
