// What a paste into a block carries (offidia's `imageFiles` / `mediaPaste`, block-media.js:694-697,
// import-html-blocks.js:345-346): the files are what was meant only when no plain text sits beside them.

/** The files a paste carries when they are what was meant: every file of `dt` when it holds at least one and no
 * plain text (a copied picture); none when it carries plain text too (a spreadsheet's cells beside their picture),
 * or no data at all. */
export function pastedFiles(dt: DataTransfer | null): File[] {
	if (dt === null) return [];
	const files = Array.from(dt.files);
	if (files.length === 0) return [];
	const text = dt.getData('text/plain');
	if (text !== '') return [];
	return files;
}
