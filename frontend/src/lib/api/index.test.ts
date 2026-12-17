/**
 * The client layer's round trip: `api.instanceservice.info` against a mocked `fetch`, for the URL it sends to and
 * the `errors[]` envelope the server answers `200 OK` with. No server, no DOM.
 *
 * The client is built per test with an injected `fetch` rather than imported from `./index`: that singleton binds
 * `globalThis.fetch` at import time, so a later stub would not reach it. The wiring (`validate`, `createApi`) is the
 * same, which is the point: a drift in the base URL or in the path the SDL states fails here, not in production.
 */

import { describe, expect, it } from 'vitest';
import { createApi, RpcClient, RpcError } from './generated';
import { validateInput } from './validation';

function jsonResponse(body: unknown) {
	return {
		ok: true,
		status: 200,
		json: async () => body
	} as Response;
}

function apiWithFetch(fetch: typeof globalThis.fetch) {
	return createApi(new RpcClient({ validate: validateInput, fetch }));
}

describe('api.instanceservice.info', () => {
	it('posts to the same origin at the path the SDL states', async () => {
		let requestedUrl: string | undefined;
		let requestedMethod: string | undefined;
		const api = apiWithFetch(async (input, init) => {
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
		const api = apiWithFetch(async () => jsonResponse({ errors: [{ code: 'internal_error', message: 'internal error' }] }));

		await expect(api.instanceservice.info.call()).rejects.toSatisfy((error: unknown) => {
			expect(error).toBeInstanceOf(RpcError);
			const rpcError = error as RpcError;
			expect(rpcError.is('internal_error')).toBe(true);
			expect(rpcError.is('invalid_body')).toBe(false);
			return true;
		});
	});
});
