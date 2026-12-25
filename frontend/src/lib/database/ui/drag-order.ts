// Reordering rows of a popover by dragging their grip (offidia's `propOrderRow`, db-colorder.js): the row under the
// pointer, cut at its middle, says where the dragged one lands, a line marks it, and the drop calls back once with the
// index the row leaves and the index it takes among the others. The keyboard way (↑/↓ on the grip) is each owner's.

/** Begin a drag of row `from` among the elements `rows()` answers, from a press on its grip. */
export function dragRow(event: PointerEvent, from: number, rows: () => HTMLElement[], ondrop: (from: number, to: number) => void): void {
	if (event.button !== 0) return;
	event.preventDefault();
	const all = rows();
	const dragged = all[from];
	if (dragged === undefined) return;
	let to: number | null = null;
	const clear = (): void => {
		for (const row of all) row.classList.remove('drop-before', 'drop-after');
	};
	const move = (ev: PointerEvent): void => {
		clear();
		to = null;
		let at = all.length - 1;
		let after = true;
		for (let i = 0; i < all.length; i++) {
			const box = all[i].getBoundingClientRect();
			if (ev.clientY < box.top + box.height / 2) {
				at = i;
				after = false;
				break;
			}
		}
		const target = all[at];
		if (target === undefined || at === from) return;
		target.classList.add(after ? 'drop-after' : 'drop-before');
		// the index among the others: the dragged row taken out first
		const place = after ? at + 1 : at;
		to = place > from ? place - 1 : place;
	};
	const stop = (): void => {
		window.removeEventListener('pointermove', move);
		window.removeEventListener('pointerup', up);
		window.removeEventListener('pointercancel', stop);
		dragged.classList.remove('dragging');
		clear();
	};
	const up = (): void => {
		stop();
		if (to !== null && to !== from) ondrop(from, to);
	};
	dragged.classList.add('dragging');
	window.addEventListener('pointermove', move);
	window.addEventListener('pointerup', up);
	// The browser took the pointer over (a touch become a scroll): nothing is dropped.
	window.addEventListener('pointercancel', stop);
}
