/**
 * The tags in a search's query (D-047, offidia's `searchTagTokens`): the tokens taken out of the words, and the query
 * a pick in the *Tags* list leaves. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { tagQuery, toggleTag, wornKeys } from './tag-query';

describe('tagQuery', () => {
	it('takes out `#name`, `#"two words"` and `-#name`, cleaned, and keeps the other words', () => {
		// Mutation caught: a quoted name split at its blank; `-#` read as worn; a `#` inside a word (`c#`) read as a
		// tag; the name left uncleaned (`#/a` sent as `/a`); the words left untrimmed.
		expect(tagQuery(' notes #Work -#done c# #"big plan" #/a/ ')).toEqual({
			tags: [
				{ name: 'Work', not: false },
				{ name: 'done', not: true },
				{ name: 'big plan', not: false },
				{ name: 'a', not: false }
			],
			rest: 'notes c#'
		});
	});

	it('takes out a `#` with no name yet, or a quote still open, narrowing nothing by the first', () => {
		// Mutation caught: a bare `#` sent as a tag, or left among the words; an unclosed quote not read while typing.
		expect(tagQuery('plan #')).toEqual({ tags: [], rest: 'plan' });
		expect(tagQuery('#"half typ')).toEqual({ tags: [{ name: 'half typ', not: false }], rest: '' });
	});
});

describe('toggleTag', () => {
	it('puts a tag the query lacks before its words, and takes out one it asks for, keeping the others', () => {
		// Mutation caught: the pick added a second time instead of taken out; a `-#` of the same tag taken for it; the
		// other tags lost; no blank left at the end for the next word.
		expect(toggleTag('plan', 'Big plan')).toBe('#"Big plan" plan ');
		expect(toggleTag('#WORK -#work plan', 'work')).toBe('-#work plan ');
		expect(toggleTag('#a plan', 'b')).toBe('#a #b plan ');
	});

	it('ticks the tags the query asks a page to wear, by key', () => {
		// Mutation caught: a `-#` tag ticked; the tick compared in the case typed.
		expect([...wornKeys('#Work -#done')]).toEqual(['work']);
	});
});
