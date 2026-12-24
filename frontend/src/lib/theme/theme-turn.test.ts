/**
 * Where the theme turn's circle stands and how far it reaches (`turnCircle`, offidia's `moTurn`, motion.js:136-149).
 * Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { turnCircle } from './theme-turn';

describe('turnCircle', () => {
	it('a fresh press is the centre, and the radius reaches the farthest corner', () => {
		// Mutation caught: the radius taken to the nearest corner (a circle that stops short of the far side);
		// the window's centre used always, whatever was pressed.
		expect(turnCircle({ x: 100, y: 50, at: 1000 }, 2000, 800, 600)).toEqual({
			x: 100,
			y: 50,
			r: Math.ceil(Math.hypot(700, 550))
		});
	});

	it('a press older than 1.5 s, or none, turns from the top middle', () => {
		// Mutation caught: a stale press placing a keyboard switch (the circle opening where the pointer went down
		// long ago); no press read as one at the origin.
		const top = { x: 400, y: 0, r: Math.ceil(Math.hypot(400, 600)) };
		expect(turnCircle({ x: 100, y: 50, at: 1000 }, 2600, 800, 600)).toEqual(top);
		expect(turnCircle(null, 2600, 800, 600)).toEqual(top);
	});
});
