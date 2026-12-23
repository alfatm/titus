// The Lucide icon set as page icons can name it: one lazy loader per icon, the sorted names, offidia's
// featured list (`PI_FEATURED`, page-icons.js:27) and the picker's search. This module is itself loaded
// lazily — by the first icon drawn or the picker's *Icons* tab — so the map of some 2200 loaders stays
// out of the main bundle.

import type { Component } from 'svelte';

export type IconComponent = Component<{ size?: number; color?: string; strokeWidth?: number }>;

const modules = import.meta.glob<{ default: IconComponent }>('/node_modules/@lucide/svelte/dist/icons/*.svelte');
const loaders = new Map(
	Object.entries(modules).map(([path, load]) => [path.slice(path.lastIndexOf('/') + 1, -'.svelte'.length), load])
);
const names = [...loaders.keys()].sort();
const featured = `file-text notebook-pen book-open library bookmark calendar clock alarm-clock house building briefcase folder archive inbox
mail message-circle messages-square users user contact star heart flag lightbulb sparkles rocket target trophy medal graduation-cap
list-todo square-check circle-check clipboard-list kanban layout-grid table chart-line chart-pie chart-column database code terminal
bug settings wrench hammer key lock shield bell megaphone link paperclip tag package truck globe map map-pin plane car store
shopping-cart credit-card wallet banknote receipt gift cake coffee utensils eighth-notes camera image video mic headphones palette
pen-tool pencil zap flame leaf sprout tree-deciduous sun moon cloud umbrella heart-pulse dumbbell brain puzzle gamepad-2 dices
flask-conical atom dna paw-print cat dog fish bird`.split(/\s+/).filter((name) => loaders.has(name));

/** Every icon name, sorted. */
export function iconNames(): readonly string[] {
	return names;
}

/** Names matching `query` (lower-cased, split on spaces and dashes; every word a prefix of a name word),
 * the featured ones first when the query is empty; at most `limit`. */
export function searchIcons(query: string, limit: number): string[] {
	const words = query.toLowerCase().split(/[\s-]+/).filter(Boolean);
	const source = words.length === 0 ? [...featured, ...names.filter((name) => !featured.includes(name))] : names;
	return source
		.filter((name) => {
			const parts = name.split('-');
			return words.every((word) => parts.some((part) => part.startsWith(word)));
		})
		.slice(0, Math.max(0, limit));
}

/** The icon's component, loaded; null for a name the set does not hold. */
export async function loadIconComponent(name: string): Promise<IconComponent | null> {
	const loader = loaders.get(name);
	if (loader === undefined) return null;
	return (await loader()).default;
}
