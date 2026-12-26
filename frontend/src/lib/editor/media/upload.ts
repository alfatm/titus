// The wire of the upload pipeline (D-025): one file to the generated create operation, the bytes as the body,
// the answer as the `src` to store; and the install's upload limit through the shared query cache, so the
// sidebar's instance query and this read serve one answer.

import { api } from '#lib/api';
import { queryClient } from '#lib/api/query-client';

import { assetSrc } from './src';

/** A finished upload: the `src` to store (`asset:<id>`), the size, and what the server serves it as. */
export interface UploadedAsset {
	src: string;
	size: number;
	mediaType: string;
}

/** Uploads one file; rejects with the API client's `RpcError` on a refusal, a `TypeError` when no server answered,
 * an `AbortError` once `signal` is aborted. */
export type Uploader = (file: File, signal?: AbortSignal) => Promise<UploadedAsset>;

/** The generated `api.assetservice.create.call({ type, body })`, the body the file itself, `type` the browser's type of it
 * (the wire answers snake_case: `media_type` becomes `mediaType` here). */
export const uploadAsset: Uploader = async (file: File, signal?: AbortSignal): Promise<UploadedAsset> => {
	const asset = await api.assetservice.create.call({ type: file.type, body: file }, { signal });
	return { src: assetSrc(asset.id), size: asset.size, mediaType: asset.media_type };
};

/** The largest upload the install takes, in bytes: `InstanceInfo.upload_max_bytes` through the shared query client
 * (`queryClient.fetchQuery` with the same options the sidebar's query uses, so the cache serves both). */
export function uploadLimit(): Promise<number> {
	return queryClient
		.fetchQuery(api.instanceservice.info.queryOptions())
		.then((info) => info.upload_max_bytes);
}