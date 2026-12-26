// The tab's one line of uploads (D-025): at most `UPLOAD_CONCURRENCY` run at once and the rest wait in the order
// they came, whatever they fill (a block, a cover, a row's files), so a drop of twenty photos does not hold twenty
// bodies in the server's memory.

/** At most this many uploads run at once in a tab; the rest wait in the order they came. */
export const UPLOAD_CONCURRENCY = 2;

export class UploadQueue {
	#running = 0;
	readonly #waiting: (() => void)[] = [];

	/** Run `task` once a place is free, in the order the tasks came; answers what it answers. A task whose `skip`
	 * says true when its turn comes is not run, and answers undefined. */
	run<T>(task: () => Promise<T>, skip?: () => boolean): Promise<T | undefined> {
		return new Promise<T | undefined>((resolve, reject) => {
			this.#waiting.push(() => {
				if (skip?.() === true) {
					resolve(undefined);
					this.#done();
					return;
				}
				task().then(resolve, reject).finally(() => this.#done());
			});
			this.#pump();
		});
	}

	#done(): void {
		this.#running -= 1;
		this.#pump();
	}

	#pump(): void {
		while (this.#running < UPLOAD_CONCURRENCY && this.#waiting.length > 0) {
			const next = this.#waiting.shift();
			if (next === undefined) return;
			this.#running += 1;
			next();
		}
	}
}

/** The tab's one queue, shared by every upload. */
export const uploadQueue: UploadQueue = new UploadQueue();
