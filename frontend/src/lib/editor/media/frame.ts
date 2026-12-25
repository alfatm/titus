// Another site's page in a frame (D-043): the `<iframe>` made by hand, its `sandbox`, `allow` and `referrerpolicy` set
// before its address and before it joins the page, so no load of it ever runs without them; made again only for a new
// address or new rights, so a re-render of the block never reloads it.

import { EMBED_ALLOW, EMBED_REFERRER } from './embed-url';

/** What the frame shows: its address, its sandbox, and its name for a screen reader. */
export interface FrameOptions {
	src: string;
	sandbox: string;
	title: string;
}

/** The frame inside `host`, `host`'s only child. */
export function sandboxedFrame(host: HTMLElement, options: FrameOptions): { update(next: FrameOptions): void; destroy(): void } {
	let now = options;
	const make = (o: FrameOptions): void => {
		const frame = document.createElement('iframe');
		frame.setAttribute('sandbox', o.sandbox);
		frame.setAttribute('allow', EMBED_ALLOW);
		frame.setAttribute('allowfullscreen', '');
		frame.setAttribute('referrerpolicy', EMBED_REFERRER);
		frame.setAttribute('loading', 'lazy');
		frame.setAttribute('title', o.title);
		frame.setAttribute('src', o.src);
		host.replaceChildren(frame);
	};
	make(now);
	return {
		update(next: FrameOptions): void {
			const fresh = next.src !== now.src || next.sandbox !== now.sandbox;
			now = next;
			if (fresh) {
				make(next);
				return;
			}
			host.firstElementChild?.setAttribute('title', next.title);
		},
		destroy(): void {
			host.replaceChildren();
		}
	};
}
