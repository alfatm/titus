// The system's file picker (offidia's `pickImages`, block-image.js:1-6): one file or many, the `accept` naming the types
// it offers (`image/*`, or `''` for any), null when the person closed it.

/** The system's file picker for one file of `accept` (`image/*`, or `''` for any): the chosen file, or null when
 * the person closed it (the input's `cancel` event). Call it from a click or a key handler: a picker needs a gesture. */
export function pickFile(accept: string): Promise<File | null> {
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		if (accept !== '') input.accept = accept;
		input.addEventListener('change', () => {
			const file = input.files?.[0] ?? null;
			input.remove();
			resolve(file);
		});
		input.addEventListener('cancel', () => {
			input.remove();
			resolve(null);
		});
		input.click();
	});
}

/** The system's file picker for any number of files of `accept` (as `pickFile`): those chosen, none when the person
 * closed it. Call it from a click or a key handler. */
export function pickFiles(accept: string): Promise<File[]> {
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.multiple = true;
		if (accept !== '') input.accept = accept;
		input.addEventListener('change', () => {
			const files = [...(input.files ?? [])];
			input.remove();
			resolve(files);
		});
		input.addEventListener('cancel', () => {
			input.remove();
			resolve([]);
		});
		input.click();
	});
}
