// The clock of formulas that read it (D-057): one naming `now` is worked out again each minute, one naming `today` when
// the day turns, and only while such a formula stands and the tab is seen. With none, no timer runs.

import { untrack } from 'svelte';

import { localDay } from '#lib/editor/date-words';
import type { Formula } from './columns';
import { parse } from './parse';
import type { Node } from './parse';

/** How often the formulas must be worked out again for the clock: each minute, when the day turns, or never. */
export type ClockNeed = 'minute' | 'day' | null;

/** The names of the functions `node` calls, a bare name that is a function's among them, in small letters. */
function called(node: Node, out: Set<string>): void {
	switch (node.kind) {
		case 'call':
			out.add(node.name.toLowerCase());
			node.args.forEach((arg) => called(arg, out));
			break;
		case 'reference':
			if (node.bare) out.add(node.ref.toLowerCase());
			break;
		case 'operator':
			called(node.left, out);
			called(node.right, out);
			break;
		case 'negation':
		case 'not':
			called(node.operand, out);
			break;
		case 'condition':
			called(node.test, out);
			called(node.yes, out);
			called(node.no, out);
			break;
		case 'literal':
			break;
	}
}

/** What clock `formulas` need: `minute` when one names `now`, `day` when one names `today`, else null. */
export function clockOf(formulas: readonly Formula[]): ClockNeed {
	const names = new Set<string>();
	for (const formula of formulas) {
		const read = parse(formula.expr);
		if ('node' in read) called(read.node, names);
	}
	if (names.has('now')) return 'minute';
	return names.has('today') ? 'day' : null;
}

/** The moment formulas read as now: moved on each minute (`minute`) or when the day turns (`day`) while `need()` asks
 * for it and the tab is seen, and at once when a hidden tab shows again. Made inside a component, which ends it. */
export class FormulaClock {
	now = $state.raw(new Date());

	constructor(need: () => ClockNeed) {
		$effect(() => {
			const kind = need();
			if (kind === null) return;
			let last = untrack(() => this.now);
			const tick = (): void => {
				if (document.visibilityState === 'hidden') return;
				const at = new Date();
				if (kind === 'day' && localDay(at) === localDay(last)) return;
				last = at;
				this.now = at;
			};
			tick();
			const timer = setInterval(tick, 60_000);
			document.addEventListener('visibilitychange', tick);
			return () => {
				clearInterval(timer);
				document.removeEventListener('visibilitychange', tick);
			};
		});
	}
}
