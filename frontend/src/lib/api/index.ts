/**
 * The API client: the generated `RpcClient` and its zod validator behind a module-level singleton, since the client
 * holds no per-request state and imperative callers have no component context to read one from.
 *
 * `baseUrl` is left empty on purpose: every generated path is absolute (`/v1/api/...`) and served by this bundle's
 * own origin — the Rust binary in production, `vite dev`'s proxy in development. The one origin is what lets a
 * later lane's session cookie ride along with no extra option and no CORS.
 *
 * A failed call throws the generated `RpcError` carrying the whole `errors[]` envelope, so a caller tests
 * `error.is('not_found')` instead of matching message text.
 */

import { createApi, RpcClient } from './generated';
import { validateInput } from './validation';

/** `validate` runs the generated zod schema first, so a bad input fails at the call site, naming the field. */
const client = new RpcClient({
	validate: validateInput
});

/** Every operation, typed, with its TanStack Query helpers. */
export const api = createApi(client);
