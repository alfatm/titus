/**
 * The lightbox's zoom arithmetic: the clamp of a zoom to hundredths inside fit and 800%, and the scroll
 * correction that keeps the pointed spot of the stage over the same spot of the picture.
 */
import { describe, expect, it } from 'vitest';

import { clampZoom, MAX_ZOOM, keepPoint } from './lightbox';

describe('clampZoom', () => {
	it('rounds to hundredths and keeps the zoom inside fit and 800%', () => {
		// Mutation caught: a zoom below fit or past 800% (0.5 or 20 riding into the width).
		expect(clampZoom(0.5)).toBe(1);
		expect(clampZoom(20)).toBe(MAX_ZOOM);
		expect(clampZoom(1.234)).toBe(1.23);
	});
});

describe('keepPoint', () => {
	it('scrolls so the point of the stage holds its own spot of the picture', () => {
		// Mutation caught: the scroll correction's sign flipped (the point drifts away from its spot).
		expect(keepPoint({ left: 0, top: 0, width: 100, height: 100 }, { left: 0, top: 0, width: 200, height: 200 }, 50, 50)).toEqual({
			dx: 50,
			dy: 50
		});
	});
});