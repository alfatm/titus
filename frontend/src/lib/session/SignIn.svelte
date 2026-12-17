<!--
	@component
	offidia's sign-in: a centred column with the workspace's name, the one button that begins the sign-in, and
	when the server was refused, a muted line under the button naming why.

	The button is a full page load, not a route: the OIDC round trip lives outside this bundle, on the server at
	`/v1/auth/start`, and the browser only comes back here — signed in — when that trip ends.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { Button } from '@ui-sdk/svelte/button';
	import * as m from '#lib/paraglide/messages.js';

	/** The server's cap on `return_to`. */
	const RETURN_TO_MAX_BYTES = 2048;

	/**
	 * The page's own `return_to`, by the server's rule: one leading slash and no second one after it, no
	 * backslash anywhere, no control character, at most 2048 bytes. `//host` and `/\host` are what an authority
	 * would start with — a browser reading either would leave this origin — and a control character truncates
	 * or scrambles the URL the browser builds. Anything else is not a path here: `/`. The server checks the same
	 * again; this only keeps a value it would refuse from making the trip.
	 */
	function safeReturnTo(value: string | null): string {
		if (value === null || new TextEncoder().encode(value).length > RETURN_TO_MAX_BYTES) return '/';
		if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
		// eslint-disable-next-line no-control-regex -- the characters this rule exists for are the control ones.
		if (/[\u0000-\u001f\u007f]/.test(value)) return '/';
		return value;
	}

	function startSignIn(): void {
		const returnTo = safeReturnTo(page.url.searchParams.get('return_to'));
		// `location.assign`, not `goto`: this leaves the app, and the SPA must not pretend it can route it.
		window.location.assign(`/v1/auth/start?return_to=${encodeURIComponent(returnTo)}`);
	}

	// The two refusals the server leaves this page with, plus the one the message does not name: any value the
	// server did not send is read as the generic one, because an unknown code is not the provider's story.
	function errorLine(code: string): string {
		return code === 'provider' ? m.signin_error_provider() : m.signin_error_oidc();
	}

	const errorCode = page.url.searchParams.get('error');
</script>

<main class="sign-in">
	<h1 class="ws">{m.shell_workspace_name()}</h1>
	<Button
		class="cursor-pointer rounded-[5px] bg-[color:var(--accent)] px-[18px] py-[7px] text-[14px] font-medium text-white hover:opacity-90"
		onclick={startSignIn}
	>
		{m.signin_button()}
	</Button>
	{#if errorCode !== null}
		<p class="error">{errorLine(errorCode)}</p>
	{/if}
</main>

<style>
	/* The centred column, filling the frame the shell would otherwise take. */
	.sign-in {
		min-height: 100vh;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		background: var(--bg);
		color: var(--fg);
		font-size: 14px;
	}

	.ws {
		margin: 0 0 20px;
		font-size: 20px;
		font-weight: 600;
	}

	/* A muted line under the button — the server's refusal, not an alarm. */
	.error {
		margin: 14px 0 0;
		max-width: 360px;
		color: var(--muted);
		font-size: 13.5px;
		text-align: center;
		line-height: 1.6;
	}
</style>
