// Runs before each file of the browser project (`setupFiles` in `vitest.config.ts`), and before its modules load: gives
// the file a `localStorage` of its own, empty and in memory. The browser's is one for the whole origin, and files run
// side by side: one that cleared it, here or between its tests, took away what another had just stored.
class OwnStorage implements Storage {
	readonly #held = new Map<string, string>();

	get length(): number {
		return this.#held.size;
	}

	clear(): void {
		this.#held.clear();
	}

	getItem(key: string): string | null {
		return this.#held.get(String(key)) ?? null;
	}

	key(index: number): string | null {
		return [...this.#held.keys()][index] ?? null;
	}

	removeItem(key: string): void {
		this.#held.delete(String(key));
	}

	setItem(key: string, value: string): void {
		this.#held.set(String(key), String(value));
	}
}

Object.defineProperty(window, 'localStorage', { configurable: true, value: new OwnStorage() });
