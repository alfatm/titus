/**
 * What a breadcrumb shows (client project): `crumbsOf` over the tree's trail and the page's own title and icon. Each
 * test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { crumbsOf } from './breadcrumb';
import type { MentionPage } from './page-ops';

describe('crumbsOf', () => {
	it('the crumbs end at the page as its document names it', () => {
		// Mutation caught: the tree's stale title or icon kept for the page itself (a title being typed would show
		// late); the ancestors dropped or reordered; an empty breadcrumb in the trash, with no tree answer, or when the
		// trail ends at another page.
		const trail: MentionPage[] = [
			{ id: 'r', title: 'Root', icon: '🌿', path: '' },
			{ id: 'm', title: 'Middle', icon: null, path: 'Root' },
			{ id: 'me', title: 'Old title', icon: '📄', path: 'Root / Middle' }
		];
		expect(crumbsOf(trail, 'me', 'New title', '⭐')).toEqual([
			{ id: 'r', title: 'Root', icon: '🌿', path: '' },
			{ id: 'm', title: 'Middle', icon: null, path: 'Root' },
			{ id: 'me', title: 'New title', icon: '⭐', path: 'Root / Middle' }
		]);
		const alone = [{ id: 'me', title: 'New title', icon: null, path: '' }];
		expect(crumbsOf(undefined, 'me', 'New title', null)).toEqual(alone);
		expect(crumbsOf([], 'me', 'New title', null)).toEqual(alone);
		expect(crumbsOf(trail.slice(0, 2), 'me', 'New title', null)).toEqual(alone);
	});
});
