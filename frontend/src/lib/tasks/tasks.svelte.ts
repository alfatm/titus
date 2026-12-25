// What the Tasks page keeps beyond one list: the member's choice of *Mine* or *All*, which this browser remembers, and
// whether the page stands, which the sidebar and the topbar read.

const STORAGE_KEY = 'titus:tasks';

/** The stored choice: `mine` alone means *Mine*; anything else, or nothing, *All*. */
function readMine(): boolean {
	try {
		return localStorage.getItem(STORAGE_KEY) === 'mine';
	} catch {
		return false;
	}
}

class TasksView {
	#mine = $state(readMine());
	/** The Tasks page stands: the sidebar marks its item and the topbar says *Tasks*. */
	shown = $state(false);

	/** Only the tasks whose text names the member. */
	get mine(): boolean {
		return this.#mine;
	}

	/** Kept for this browser; a storage that refuses leaves the choice to this tab. */
	setMine(mine: boolean): void {
		this.#mine = mine;
		try {
			if (mine) localStorage.setItem(STORAGE_KEY, 'mine');
			else localStorage.removeItem(STORAGE_KEY);
		} catch {
			/* Nothing to say: the choice stands for this tab. */
		}
	}
}

export const tasksView: TasksView = new TasksView();
