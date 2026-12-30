// Snapshot integration for unkernel Web Front-end
// ============================================
//
// Uses unkernel's native vm.snapshot() API to capture and restore guest state.
// Snapshots are stored in S3-compatible storage (SeaweedFS) via presigned URLs.
//
// Usage:
//   import { snapshotCreate, snapshotRestore, snapshotList } from "./snapshot-integration";
//   const info = await snapshotCreate(vm, "my-checkpoint");
//   const bytes = await snapshotRestore(info.id);
//
// Requirements:
// - S3-compatible bucket with credentials (SNAPSHOT_S3_* env vars on the server)
// - Browser with WebAssembly JSPI support

import { decodeSnapshot, encodeSnapshot, type KernelSnapshot } from "../../js/core/snapshot.ts";

const SNAPSHOT_API = typeof __VITE_SNAPSHOT_API__ !== "undefined" && __VITE_SNAPSHOT_API__ !== "" ? __VITE_SNAPSHOT_API__ : "/api";

export interface SnapshotInfo {
	id: string;
	label: string;
	createdAt: string;
	size: number;
}

/** Fetch with fallback: try configured API first, fall back to relative /api. */
async function fetchSnapshot(url: string, options?: RequestInit): Promise<Response> {
	const res = await fetch(url, { ...options, cache: "no-store" });
	if (res.ok) return res;
	// If the configured API URL fails (e.g. old jaunt.sslip.mywire.org host),
	// fall back to relative URL on the current origin.
	if (url.startsWith("http")) {
		const relUrl = url.replace(/^https?:\/\/[^/]+/, "");
		const res2 = await fetch(relUrl, { ...options, cache: "no-store" });
		if (res2.ok) return res2;
	}
	return res;
}

/** Compute MD5 hash and return base64-encoded digest for Content-MD5 header. */
async function md5Base64(data: Uint8Array): Promise<string> {
	const hash = await crypto.subtle.digest("MD5", new Uint8Array(data));
	return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

/** List all snapshots stored on the server. */
export async function snapshotList(): Promise<SnapshotInfo[]> {
	const res = await fetchSnapshot(`${SNAPSHOT_API}/snapshots`);
	if (!res.ok) throw new Error(`Snapshot list failed: ${res.status}`);
	const data = await res.json();
	return data.snapshots || data;
}

/** Get a presigned PUT URL for uploading a new snapshot. Returns { id, url }. */
export async function snapshotCreateUrl(label: string): Promise<{ id: string; url: string }> {
	const res = await fetchSnapshot(`${SNAPSHOT_API}/snapshots`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ label }),
	});
	if (!res.ok) throw new Error(`Snapshot create failed: ${res.status}`);
	return await res.json();
}

/** Get a presigned GET URL for downloading a snapshot. */
export async function snapshotGetUrl(id: string): Promise<string> {
	const res = await fetchSnapshot(`${SNAPSHOT_API}/snapshots/${id}/url`);
	if (!res.ok) throw new Error(`Snapshot URL failed: ${res.status}`);
	const { url } = await res.json();
	return url;
}

/** Create a snapshot from a running VM: park the guest, serialize state,
 *  upload to S3, and return snapshot metadata. */
export async function snapshotCreate(vm: any, label: string): Promise<SnapshotInfo> {
	// Park the VM and capture its full state (CPU, memory, devices)
	const snap = await vm.snapshot({ stop: true });
	const snapshotBytes = encodeSnapshot(snap);

	// Get a presigned PUT URL from the server
	const { id, url: putUrl } = await snapshotCreateUrl(label);

	// Upload the snapshot binary directly to S3
	// SeaweedFS requires Content-MD5 header for PUT requests
	const md5 = await md5Base64(snapshotBytes);
	const res = await fetch(putUrl, {
		method: "PUT",
		body: snapshotBytes as unknown as BodyInit,
		headers: {
			"content-type": "application/octet-stream",
			"content-md5": md5,
		},
	});
	if (!res.ok) {
		const body = await res.text().catch(() => "");
		throw new Error(`Snapshot upload failed: ${res.status} ${body}`);
	}

	return { id, label, createdAt: new Date().toISOString(), size: snapshotBytes.length };
}

/** Download a snapshot from S3 and return its decoded KernelSnapshot. */
export async function snapshotRestore(id: string): Promise<KernelSnapshot> {
	const getUrl = await snapshotGetUrl(id);
	const res = await fetch(getUrl, { cache: "no-store" });
	if (!res.ok) throw new Error(`Snapshot download failed: ${res.status}`);
	const bytes = new Uint8Array(await res.arrayBuffer());
	return decodeSnapshot(bytes);
}
