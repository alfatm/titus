/** Naming a member in a comment: where an `@` is read, a field's text to the body sent and back, the body as it shows,
 * and the members a query finds. The labels are remembered for the module's life, so each test names its own members.
 * Each test names in a comment the mutation it catches. */
import { describe, expect, it } from 'vitest';

import { bodyParts, labelFor, mentionQuery, peopleFor, toBody, toText } from './comment-mentions';
import type { MentionPerson } from './page-ops';

describe('a comment names a member', () => {
	it('an @ is read where a name can start', () => {
		// Mutations caught: an e-mail address opening the list (`a@b`); the list back after a pick (the trailing space);
		// a line break or a 41st character still read as a name.
		expect(mentionQuery('@gr', 3)).toEqual({ start: 0, query: 'gr' });
		expect(mentionQuery('hi @gr', 6)).toEqual({ start: 3, query: 'gr' });
		expect(mentionQuery('(@gr', 4)).toEqual({ start: 1, query: 'gr' });
		expect(mentionQuery('"@gr', 4)).toEqual({ start: 1, query: 'gr' });
		expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
		expect(mentionQuery('@grace', 3)).toEqual({ start: 0, query: 'gr' }); // up to the caret
		expect(mentionQuery('@Ann Lee', 8)).toEqual({ start: 0, query: 'Ann Lee' });
		expect(mentionQuery('a@b', 3)).toBeNull();
		expect(mentionQuery('@Grace ', 7)).toBeNull();
		expect(mentionQuery('@ g', 3)).toBeNull();
		expect(mentionQuery('@gr\nx', 5)).toBeNull();
		expect(mentionQuery('no at', 5)).toBeNull();
		const forty = `@${'a'.repeat(40)}`;
		expect(mentionQuery(forty, forty.length)).toEqual({ start: 0, query: 'a'.repeat(40) });
		expect(mentionQuery(`${forty}a`, forty.length + 1)).toBeNull();
	});

	it('a name is sent as its member and comes back', () => {
		// Mutations caught: the shorter label first (`@Ann Lee` sent as Ann and ` Lee`); a label followed by a letter
		// taken (`@Anna`); two namesakes with one id; a name's line break kept in its label; a nameless member labelled
		// by a bare `@`.
		const ann = { id: 'a-1', name: 'Ann' };
		const annLee = { id: 'a-2', name: 'Ann Lee' };
		expect(labelFor(ann)).toBe('@Ann');
		expect(labelFor(annLee)).toBe('@Ann Lee');
		const text = '@Ann Lee and @Ann, not @Anna';
		expect(toBody(text)).toBe('@[a-2] and @[a-1], not @Anna');
		expect(toText(toBody(text), [ann, annLee])).toBe(text);

		const withEmail = { id: 'a-3', name: 'Ann', email: 'ann3@x.y' };
		const without = { id: 'a-4', name: 'Ann', email: null };
		expect(labelFor(withEmail)).toBe('@Ann (ann3@x.y)');
		expect(labelFor(without)).toBe('@Ann (2)');
		expect(labelFor(without)).toBe('@Ann (2)'); // the same member, the same label
		expect(labelFor(ann)).toBe('@Ann');
		expect(toBody('@Ann (2) @Ann (ann3@x.y) @Ann')).toBe('@[a-4] @[a-3] @[a-1]');

		expect(labelFor({ id: 'b-1', name: 'Bo  \n Ek' })).toBe('@Bo Ek');
		expect(toBody('@Bo Ek!')).toBe('@[b-1]!');
		expect(labelFor({ id: 'n-1', name: ' ', email: 'n@x.y' })).toBe('@n@x.y');
		expect(labelFor({ id: 'n-2', name: '' })).toBe('@n-2');
		expect(toBody('one @ a time')).toBe('one @ a time');
		expect(toText('@[b-1] @[zz-9]', [{ id: 'b-1', name: 'Bo Ek' }])).toBe('@Bo Ek @[zz-9]'); // an unknown id is text
	});

	it('a body shows each member by the name now', () => {
		// Mutations caught: an unknown id dropped or shown as a member; the parts out of order; an address cut by a
		// mention.
		const parts = bodyParts('see https://x.y/a, @[c-1] and @[c-9].', [{ id: 'c-1', name: 'Cy Now' }]);
		expect(parts).toEqual([
			{ text: 'see ' },
			{ text: 'https://x.y/a', href: 'https://x.y/a' },
			{ text: ', ' },
			{ text: '@Cy Now', person: 'c-1' },
			{ text: ' and @[c-9].' }
		]);
		const plain = 'plain @x text, no address';
		expect(bodyParts(plain, []).map((part) => part.text).join('')).toBe(plain);
		expect(bodyParts(plain, [])).toHaveLength(1);
	});

	it('people are found by name, then by e-mail', () => {
		// Mutations caught: the e-mail before the name; a later word before the name's start; case read; more than
		// the limit; the order within one rank lost.
		const person = (id: string, name: string, email: string | null): MentionPerson => ({ id, name, email });
		const word = person('p1', 'Bob Annson', 'b@x.y');
		const holds = person('p2', 'Hanna', 'h@x.y');
		const mail = person('p3', 'Zed', 'anna@x.y');
		const starts = person('p4', 'Anne', null);
		const upper = person('p5', 'ANNIKA', null);
		const none = person('p6', 'Carl', null);
		const people = [word, holds, mail, starts, upper, none];
		expect(peopleFor('Ann', people, 8)).toEqual([starts, upper, word, holds, mail]);
		expect(peopleFor('ann', people, 2)).toEqual([starts, upper]);
		expect(peopleFor('', people, 8)).toEqual(people);

		const many = Array.from({ length: 10 }, (_, i) => person(`m${i}`, `Al ${i}`, null));
		expect(peopleFor('', many, 8)).toEqual(many.slice(0, 8));
		expect(peopleFor('al', many, 8)).toEqual(many.slice(0, 8));
	});
});
