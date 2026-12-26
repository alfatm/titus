// A dragged edge, the sidebar's and the side panel's (offidia's `sideRzDown` and `.peek-rz`): a left press on the edge
// followed across the window. Moves under 3px are not a drag; once one starts, `document.body` wears `bodyClass` until
// the release, for the page-wide cursor. The edge captures the pointer, so a release outside the window still ends the
// drag, and a `pointercancel` ends it as a release would.

/** What the edge's owner is told of the press. */
export interface EdgeDrag {
	/** The pointer stands `dx` px right of where it was pressed; called only once the drag has started. */
	move(dx: number): void;
	/** The press ended: `moved` whether it ever dragged, `released` false for a cancel. */
	end(moved: boolean, released: boolean): void;
}

/** Follow the press `event` on an edge. Answers the stop, which takes the listeners and the class off without telling
 * `end`: for an edge that goes away mid-drag, or a second press that ends the first. */
export function followEdge(event: PointerEvent, bodyClass: string, drag: EdgeDrag): () => void {
	const edge = event.currentTarget;
	if (edge instanceof Element) {
		try {
			edge.setPointerCapture(event.pointerId);
		} catch {
			/* A pointer already gone has nothing to capture; the window's listeners still see its end. */
		}
	}
	const x0 = event.clientX;
	let moved = false;

	const move = (ev: PointerEvent): void => {
		const dx = ev.clientX - x0;
		if (!moved) {
			if (Math.abs(dx) < 3) return;
			moved = true;
			document.body.classList.add(bodyClass);
		}
		drag.move(dx);
	};
	const up = (ev: PointerEvent): void => {
		stop();
		drag.end(moved, ev.type === 'pointerup');
	};
	const stop = (): void => {
		window.removeEventListener('pointermove', move);
		window.removeEventListener('pointerup', up);
		window.removeEventListener('pointercancel', up);
		document.body.classList.remove(bodyClass);
	};
	window.addEventListener('pointermove', move);
	window.addEventListener('pointerup', up);
	window.addEventListener('pointercancel', up);
	return stop;
}
