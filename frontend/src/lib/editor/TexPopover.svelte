<!--
	The editor of one equation (D-040, offidia's `.texpop`), mounted once by a page that can change, outside the page
	so its field's input never reaches the page's own. The commands of `math-chip.ts` open it: over an equation, or
	empty at the caret. A monospace field with the TeX, a live preview, *Done*. Enter, *Done* and a press outside it
	save; Shift+Enter is a new line; Escape puts the equation back as it was; saving it empty removes the equation;
	each save one undo step. Closed by a key or *Done*, the focus and the caret go back after the equation.

	Typed TeX never vanishes. The equation is followed through other people's edits of its text; one a peer deleted
	meanwhile keeps the field open with a line saying so, and saving puts it back at the end of that text. When the
	text itself is gone (its block deleted, or turned into code), the popover stays open, saying so, until Escape.

	Over an equation block the field holds the block's whole text, and the block is drawn from it as it is typed: a save
	writes it as one undo step that selects the block again, saving it empty leaves the block empty, and closed by a key the block stands selected. A block deleted
	or turned meanwhile keeps the popover open, saying so, until Escape.
-->
<script lang="ts">
	import { onDestroy, tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import { editKey, textLive, textStep } from './assist';
	import {
		TEX_OPEN,
		caretAfterNth,
		drawMath,
		outsideTex,
		setTexOpener,
		storedOf,
		storedSpans,
		texEditable,
		texSpanHtml
	} from './math-chip';
	import type { TexBlockRequest, TexRequest } from './math-chip';
	import { mapIndex, textOffsetOfHtmlIndex } from './model/caret-map';
	import { sanitizeInline } from './model/sanitize';

	/** The equation being edited inside a text; null while the popover hides or stands over a block. */
	let req = $state<TexRequest | null>(null);
	/** The equation block being edited; null while the popover hides or stands over an equation inside a text. */
	let blk = $state<TexBlockRequest | null>(null);
	/** What the field holds. */
	let value = $state('');
	/** A peer deleted the equation meanwhile: saving puts it back at the end of the text. */
	let lost = $state(false);
	/** The text it stood in is gone: nothing can be saved. */
	let gone = $state(false);
	/** Where the equation stands in its stored text: the index its span opens at, or for a fresh one where it goes
	 * (-1: at the end, the place it was to go having been deleted). Followed through every change of that text. */
	let at = 0;
	let stopWatch: (() => void) | null = null;

	let boxEl = $state<HTMLElement | null>(null);
	let fieldEl = $state<HTMLTextAreaElement | null>(null);
	let previewEl = $state<HTMLElement | null>(null);
	let left = $state(0);
	let top = $state(0);

	/** Open over `next`; an equation already open is saved first. One that cannot be, its text gone, keeps the popover: what
	 * was typed never vanishes, Escape alone drops it. */
	function open(next: TexRequest | TexBlockRequest): void {
		if (req !== null || blk !== null) {
			if (gone) {
				fieldEl?.focus();
				return;
			}
			finish(true, false);
		}
		value = next.tex;
		lost = false;
		gone = false;
		if ('block' in next) {
			blk = next;
			const { model, id } = next.block;
			stopWatch = model.observe((ids) => {
				if (ids.has(id)) gone = model.block(id)?.type !== 'equation';
			});
		} else {
			req = next;
			at = next.at;
			stopWatch = next.ctx.model.observe((ids) => follow(ids));
		}
		void tick().then(() => {
			place(next.anchor);
			fieldEl?.focus();
			fieldEl?.select();
		});
	}

	setTexOpener(open);
	onDestroy(() => {
		setTexOpener(null);
		stopWatch?.();
		blk?.draft?.(null);
	});

	/** Under the equation, 6 px down and clamped into the window; above it when there is no room below. */
	function place(anchor: DOMRect): void {
		const box = boxEl;
		if (box === null) return;
		left = Math.max(8, Math.min(anchor.left, window.innerWidth - box.offsetWidth - 8));
		const below = anchor.bottom + 6;
		top = below + box.offsetHeight > window.innerHeight - 8 ? Math.max(8, anchor.top - 6 - box.offsetHeight) : below;
	}

	/** A change of the page: where the equation went, whether a peer deleted it, whether its text still stands. */
	function follow(ids: Set<string>): void {
		const r = req;
		if (r === null || !ids.has(r.ctx.id)) return;
		const { ctx } = r;
		if (!textLive(ctx) || !texEditable(ctx)) {
			gone = true;
			lost = true;
			return;
		}
		gone = false;
		if (lost || at < 0) return;
		const delta = ctx.model.textDelta(ctx.id, ctx.cell === undefined ? undefined : [ctx.cell[0], ctx.cell[1]]);
		if (delta === undefined) return;
		if (r.fresh) {
			at = mapIndex(delta, at) ?? -1;
			return;
		}
		// followed by a character inside its opening tag: a change right before or after it does not lose it
		const moved = mapIndex(delta, at + 1);
		if (moved === undefined || !(storedOf(ctx) ?? '').startsWith(TEX_OPEN, moved - 1)) {
			lost = true;
			return;
		}
		at = moved - 1;
	}

	/** Close: saved (`save`) or put back as it was; the caret after the equation when closed by a key or *Done*
	 * (`byKey`). A save while the text is gone keeps the popover open. */
	function finish(save: boolean, byKey: boolean): void {
		if (blk !== null) {
			finishBlock(save, byKey);
			return;
		}
		const r = req;
		if (r === null) return;
		if (save && gone) return;
		req = null;
		stopWatch?.();
		stopWatch = null;
		const { ctx } = r;
		const html = storedOf(ctx);
		if (html === undefined) return;
		const tex = value.trim();
		const spans = storedSpans(html);
		const own = r.fresh || lost ? undefined : spans.find((one) => one.start === at);
		if (!save) {
			if (!byKey) return;
			if (own !== undefined) caretAfterNth(ctx, spans.indexOf(own), textOffsetOfHtmlIndex(html, own.end));
			else ctx.nav.focus(editKey(ctx), textOffsetOfHtmlIndex(html, at < 0 ? html.length : at));
			return;
		}
		// where the equation goes, and what the text becomes
		let start: number;
		let next: string;
		if (own !== undefined) {
			start = own.start;
			next = html.slice(0, own.start) + (tex === '' ? '' : texSpanHtml(tex)) + html.slice(own.end);
		} else {
			start = r.fresh && at >= 0 ? outsideTex(html, at) : html.length;
			next = tex === '' ? html : html.slice(0, start) + texSpanHtml(tex) + html.slice(start);
		}
		const offset = textOffsetOfHtmlIndex(html, start);
		if (next !== html) {
			textStep(ctx, offset, () => {
				ctx.el.innerHTML = sanitizeInline(next); // the stored text may be a peer's own, past the sanitiser
			});
		}
		if (!byKey) return;
		if (tex === '') ctx.nav.focus(editKey(ctx), offset);
		else caretAfterNth(ctx, storedSpans(html).filter((one) => one.start < start).length, offset + tex.length);
	}

	/** `finish` over an equation block: a save writes the field as the block's text, one undo step that selects the
	 * block again; closed by a key, the block stands selected. */
	function finishBlock(save: boolean, byKey: boolean): void {
		const r = blk;
		if (r === null) return;
		if (save && gone) return;
		blk = null;
		stopWatch?.();
		stopWatch = null;
		r.draft?.(null);
		const { model, undo, nav, id } = r.block;
		const view = model.block(id);
		if (view === undefined || view.type !== 'equation') return;
		const tex = value.trim();
		if (save && (view.text ?? '') !== tex) undo.structural({ selection: [id] }, () => model.setText(id, tex));
		if (byKey) nav.selection?.select([id]);
	}

	function onKeydown(event: KeyboardEvent): void {
		// the page's own keys (its undo among them) never take a keystroke meant for the field
		event.stopPropagation();
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault();
			finish(true, true);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			finish(false, true);
		}
	}

	/** A press outside the popover saves it, and leaves the press its own work. */
	function onOutside(event: PointerEvent): void {
		if ((req === null && blk === null) || boxEl === null) return;
		const target = event.target;
		if (target instanceof Node && boxEl.contains(target)) return;
		finish(true, false);
	}

	/** Save what is open, as a press outside does: the page is about to stop changing (a lock, D-039), and typed TeX
	 * never vanishes. */
	export function settle(): void {
		finish(true, false);
	}

	// Over an equation block the block itself is drawn from the field as it is typed (offidia's), nothing stored.
	$effect(() => {
		const tex = value;
		blk?.draft?.(tex);
	});

	// The preview: the field's TeX drawn as an equation is, through the same shadow root.
	$effect(() => {
		const el = previewEl;
		const tex = value;
		if (el === null) return;
		el.textContent = tex;
		drawMath(el);
	});
</script>

<svelte:window onpointerdown={onOutside} />

{#if req !== null || blk !== null}
	<div
		bind:this={boxEl}
		class="texpop"
		role="dialog"
		aria-label={m.tex_editor()}
		data-texpop
		style="left:{left}px; top:{top}px"
	>
		<textarea
			bind:this={fieldEl}
			bind:value
			class="field"
			rows="1"
			spellcheck="false"
			placeholder="E = mc^2"
			aria-label={m.tex_field()}
			onkeydown={onKeydown}
		></textarea>
		{#if gone}
			<p class="note" role="status">{blk !== null ? m.tex_block_gone() : m.tex_gone()}</p>
		{:else if lost}
			<p class="note" role="status">{m.tex_deleted()}</p>
		{/if}
		<div class="row">
			<div class="preview" aria-live="polite">
				{#if value.trim() === ''}
					<span class="empty">{m.tex_empty()}</span>
				{:else}
					<span bind:this={previewEl} data-tex-preview></span>
				{/if}
			</div>
			<button type="button" class="done" title="Enter" disabled={gone} onclick={() => finish(true, true)}>
				{m.tex_done()} ↵
			</button>
		</div>
	</div>
{/if}

<style>
	/* offidia's `.texpop`, on the format bar's layer: over the page, under the menu and the dialogs. */
	.texpop {
		position: fixed;
		z-index: 5;
		display: flex;
		flex-direction: column;
		gap: 6px;
		width: min(420px, calc(100vw - 16px));
		padding: 8px;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--glass-shadow);
	}

	.field {
		width: 100%;
		min-height: 34px;
		padding: 6px 8px;
		font: 13px/1.5 var(--mono);
		color: var(--fg);
		background: var(--side);
		border: 1px solid var(--line);
		border-radius: 5px;
		outline: none;
		resize: vertical;
	}

	.field:focus {
		border-color: var(--accent);
	}

	.note {
		margin: 0;
		font-size: 12px;
		color: var(--danger);
	}

	.row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.preview {
		flex: 1;
		min-width: 0;
		min-height: 22px;
		overflow-x: auto;
		overflow-y: hidden;
		color: var(--fg);
	}

	.empty {
		color: var(--muted);
		font-size: 13px;
	}

	.done {
		border: 0;
		border-radius: 5px;
		padding: 3px 10px;
		font: inherit;
		font-size: 13px;
		white-space: nowrap;
		color: var(--bg);
		background: var(--accent);
		cursor: pointer;
	}

	.done:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
