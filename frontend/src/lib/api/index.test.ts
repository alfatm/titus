/**
 * The app's one client, `api` of `./index`, against a stubbed `fetch`: the URL it sends to and the `errors[]`
 * envelope the server answers `200 OK` with. No server, no DOM.
 *
 * The client binds `globalThis.fetch` when it is built, so each test stubs `fetch` first and imports `./index`
 * afresh: a drift in its base URL, or in the path the SDL states, fails here and not in production.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { RpcError } from './generated';

function jsonResponse(body: unknown) {
	return {
		ok: true,
		status: 200,
		json: async () => body
	} as Response;
}

async function apiOver(fetch: typeof globalThis.fetch) {
	vi.resetModules();
	vi.stubGlobal('fetch', fetch);
	return (await import('./index')).api;
}

describe('api.instanceservice.info', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('posts to the same origin at the path the SDL states', async () => {
		let requestedUrl: string | undefined;
		let requestedMethod: string | undefined;
		const api = await apiOver(async (input, init) => {
			requestedUrl = String(input);
			requestedMethod = init?.method;
			return jsonResponse({ data: { version: '0.1.0' } });
		});

		const result = await api.instanceservice.info.call();

		expect(requestedUrl).toBe('/v1/api/instance/info');
		expect(requestedMethod).toBe('POST');
		expect(result.version).toBe('0.1.0');
	});

	it('throws the typed RpcError, carrying the server error code, on the errors[] envelope', async () => {
		const api = await apiOver(async () =>
			jsonResponse({ errors: [{ code: 'internal_error', message: 'internal error' }] })
		);

		// `resetModules` gave `./index` its own copy of the generated module, so the class is told by name.
		await expect(api.instanceservice.info.call()).rejects.toSatisfy((error: unknown) => {
			const rpcError = error as RpcError;
			expect(rpcError.constructor.name).toBe(RpcError.name);
			expect(rpcError.is('internal_error')).toBe(true);
			expect(rpcError.is('invalid_body')).toBe(false);
			return true;
		});
	});
});
