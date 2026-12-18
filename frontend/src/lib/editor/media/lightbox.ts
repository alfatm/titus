// The zoom arithmetic of the full-screen picture (offidia's `setZoom`, block-image-tools.js:120-140): a zoom
// kept to hundredths inside fit and 800%, and the scroll correction that holds the pointed spot of the stage
// over the same spot of the picture while its box grows.

/** The largest zoom the viewer takes (offidia's `Math.min(8, …)`: 800%). */
export const MAX_ZOOM = 8;

/** A box a picture or the stage takes in the viewport. */
export interface Box {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** `z` rounded to hundredths and clamped to [1, MAX_ZOOM]; 1 is "fit to the window". */
export function clampZoom(z: number): number {
	return Math.min(MAX_ZOOM, Math.max(1, Math.round(z * 100) / 100));
}

/** The scroll that keeps the point (`px`, `py`) of the stage over the same spot of the picture after its box
 * went from `before` to `after` (offidia's scroll correction): the spot's fraction of the picture before the
 * change, read against the picture's new box. */
export function keepPoint(before: Box, after: Box, px: number, py: number): { dx: number; dy: number } {
	const fx = before.width !== 0 ? (px - before.left) / before.width : 0.5;
	const fy = before.height !== 0 ? (py - before.top) / before.height : 0.5;
	return {
		dx: after.left + fx * after.width - px,
		dy: after.top + fy * after.height - py
	};
}