// The text of an imported file: what encoding wrote it, as far as the bytes tell.

/** The bytes as text: UTF-16 when a byte-order mark says so, else UTF-8 (its mark dropped) when the bytes are valid
 * UTF-8, else windows-1251, what Russian Windows wrote plain text in. Line endings become `\n`. */
export function decodeText(bytes: Uint8Array): string {
	let text: string;
	if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
	else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
	else {
		try {
			text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		} catch {
			text = new TextDecoder('windows-1251').decode(bytes);
		}
	}
	return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}
