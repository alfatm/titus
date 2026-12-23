import type { Component } from 'svelte';
import { COLOR_NAMES } from '#lib/editor/model/schema';

export interface IconRef { name: string; color: string }

type IconComponent = Component<{ size?: number; color?: string; strokeWidth?: number }>;
const modules = import.meta.glob<{ default: IconComponent }>('/node_modules/@lucide/svelte/dist/icons/*.svelte');
const loaders = new Map(Object.entries(modules).map(([path, load]) => [
	path.slice(path.lastIndexOf('/') + 1, -'.svelte'.length), load
]));
const names = [...loaders.keys()].sort();
const cache = new Map<string, Promise<IconComponent | null>>();
const featured = `file-text notebook-pen book-open library bookmark calendar clock alarm-clock house building briefcase folder archive inbox
mail message-circle messages-square users user contact star heart flag lightbulb sparkles rocket target trophy medal graduation-cap
list-todo square-check circle-check clipboard-list kanban layout-grid table chart-line chart-pie chart-column database code terminal
bug settings wrench hammer key lock shield bell megaphone link paperclip tag package truck globe map map-pin plane car store
shopping-cart credit-card wallet banknote receipt gift cake coffee utensils eighth-notes camera image video mic headphones palette
pen-tool pencil zap flame leaf sprout tree-deciduous sun moon cloud umbrella heart-pulse dumbbell brain puzzle gamepad-2 dices
flask-conical atom dna paw-print cat dog fish bird`.split(/\s+/).filter((name) => loaders.has(name));

export function parseIcon(value: string): IconRef | null {
	const match = /^icon:([a-z0-9]+(?:-[a-z0-9]+)*)(?::([a-z]+))?$/.exec(value);
	if (match === null || !loaders.has(match[1]) || (match[2] !== undefined && !COLOR_NAMES.includes(match[2]))) return null;
	return { name: match[1], color: match[2] ?? '' };
}

export function iconValue(name: string, color: string): string {
	return `icon:${name}${color === '' ? '' : `:${color}`}`;
}

export function iconNames(): readonly string[] {
	return names;
}

export function searchIcons(query: string, limit: number): string[] {
	const words = query.toLowerCase().split(/[\s-]+/).filter(Boolean);
	const source = words.length === 0 ? [...featured, ...names.filter((name) => !featured.includes(name))] : names;
	return source.filter((name) => {
		const parts = name.split('-');
		return words.every((word) => parts.some((part) => part.startsWith(word)));
	}).slice(0, Math.max(0, limit));
}

export function loadIcon(name: string): Promise<IconComponent | null> {
	const loader = loaders.get(name);
	if (loader === undefined) return Promise.resolve(null);
	let promise = cache.get(name);
	if (promise === undefined) {
		promise = loader().then((module) => module.default);
		cache.set(name, promise);
	}
	return promise;
}
