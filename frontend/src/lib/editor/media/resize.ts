// The width an edge drag of a picture gives it (offidia's `startImageResize`, block-image-tools.js:40-52):
// the width at the press plus the pointer's travel — the left handle growing leftward, a centred picture
// growing on both sides — rounded and clamped so the picture is never 0px wide, nor wider than the column.

/** The narrowest a picture may be dragged to, in pixels. */
export const MIN_IMAGE_WIDTH = 60;

/** The width a drag gives a picture: `w0` the frame's width at the press, `dx` the pointer's travel since,
 * `side` the handle held, `align` the block's (absent: left), `max` the column's width. A left handle grows
 * leftward; a centred picture grows on both sides (twice the travel). Rounded, clamped to
 * [MIN_IMAGE_WIDTH, max(80, max)]. offidia's `startImageResize` (block-image-tools.js:40-52). */
export function resizedWidth(
	w0: number,
	dx: number,
	side: 'l' | 'r',
	align: 'center' | 'right' | undefined,
	max: number
): number {
	const k = (side === 'l' ? -1 : 1) * (align === 'center' ? 2 : 1);
	return Math.round(Math.max(MIN_IMAGE_WIDTH, Math.min(Math.max(80, max), w0 + k * dx)));
}
