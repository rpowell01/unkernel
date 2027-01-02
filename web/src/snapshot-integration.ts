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
import { decodeKwsparse, gzipBlob, gunzipIfNeeded } from "../../js/core/kwsparse.ts";
import { dataDiskStore, importDataDisk, DATA_DISK_NAME, DATA_DISK_VERSION } from "../../js/web/disk.ts";
import { KW } from "./kw.ts";

const SNAPSHOT_API = typeof __VITE_SNAPSHOT_API__ !== "undefined" && __VITE_SNAPSHOT_API__ !== "" ? __VITE_SNAPSHOT_API__ : "/api";

export interface SnapshotInfo {
	id: string;
	label: string;
	createdAt: string;
	size: number;
}

/** Bundle format: [4 bytes: snapLen][snapBytes][4 bytes: identityLen][identity JSON][4 bytes: diskLen][diskBytes] */
function bundleSnapshot(snapBytes: Uint8Array, diskBytes: Uint8Array | null, diskIdentity?: { identity: string; gen: number; uid: string } | null): Uint8Array {
	const snapLen = snapBytes.length;
	const identityStr = diskIdentity ? JSON.stringify(diskIdentity) : "";
	const identityBytes = new TextEncoder().encode(identityStr);
	const identityLen = identityBytes.length;
	const diskLen = diskBytes ? diskBytes.length : 0;
	const out = new Uint8Array(4 + snapLen + 4 + identityLen + 4 + diskLen);
	let off = 0;
	out.set(new Uint8Array([(snapLen >>> 24) & 0xff, (snapLen >>> 16) & 0xff, (snapLen >>> 8) & 0xff, snapLen & 0xff]), off);
	off += 4;
	out.set(snapBytes, off);
	off += snapLen;
	out.set(new Uint8Array([(identityLen >>> 24) & 0xff, (identityLen >>> 16) & 0xff, (identityLen >>> 8) & 0xff, identityLen & 0xff]), off);
	off += 4;
	if (identityBytes.length > 0) out.set(identityBytes, off);
	off += identityLen;
	out.set(new Uint8Array([(diskLen >>> 24) & 0xff, (diskLen >>> 16) & 0xff, (diskLen >>> 8) & 0xff, diskLen & 0xff]), off);
	off += 4;
	if (diskBytes) out.set(diskBytes, off);
	console.log("[snapshot] bundleSnapshot: snapBytes=", snapLen, "bytes, identityLen=", identityLen, "bytes, diskBytes=", diskLen ?? 0, "bytes, total=", out.length, "bytes");
	return out;
}

function unbundleSnapshot(bundle: Uint8Array): { snapBytes: Uint8Array; diskBytes: Uint8Array | null; diskIdentity?: { identity: string; gen: number; uid: string } | null } {
	if (bundle.length < 8) throw new Error("Invalid snapshot bundle: too short");
	let off = 0;
	const snapLen = (bundle[off]! << 24) | (bundle[off + 1]! << 16) | (bundle[off + 2]! << 8) | bundle[off + 3]!;
	off += 4;
	const snapBytes = bundle.slice(off, off + snapLen);
	off += snapLen;
	const identityLen = (bundle[off]! << 24) | (bundle[off + 1]! << 16) | (bundle[off + 2]! << 8) | bundle[off + 3]!;
	off += 4;
	let diskIdentity: { identity: string; gen: number; uid: string } | null = null;
	if (identityLen > 0) {
		const identityText = new TextDecoder().decode(bundle.slice(off, off + identityLen));
		diskIdentity = JSON.parse(identityText);
		console.log("[snapshot] unbundleSnapshot: read disk identity:", diskIdentity);
	}
	off += identityLen;
	const diskLen = (bundle[off]! << 24) | (bundle[off + 1]! << 16) | (bundle[off + 2]! << 8) | bundle[off + 3]!;
	off += 4;
	let diskBytes: Uint8Array | null = null;
	if (diskLen > 0) diskBytes = bundle.slice(off, off + diskLen);
	console.log("[snapshot] unbundleSnapshot: total=", bundle.length, "bytes, snapBytes=", snapLen, "bytes, diskIdentity=", !!diskIdentity, "diskBytes=", diskLen ?? 0, "bytes");
	return { snapBytes, diskBytes, diskIdentity };
}

/** Read the data disk identity from IndexedDB (works for both IDB and OPFS fenced disks). */
async function readDataDiskIdentity(): Promise<{ identity: string; gen: number; uid: string } | null> {
	const { store } = dataDiskStore(0, { name: DATA_DISK_NAME, version: DATA_DISK_VERSION });
	try {
		const meta = await store.meta();
		if (meta.identity) {
			const identity = meta.identity;
			const gen = meta.gen ?? 0;
			const uid = meta.uid ?? "";
			console.log("[snapshot] readDataDiskIdentity: found", identity, "gen=", gen, "uid=", uid);
			return { identity, gen, uid };
		}
		return null;
	} catch (e) {
		console.log("[snapshot] readDataDiskIdentity: failed:", e);
		return null;
	} finally {
		await store.close();
	}
}

/** Export the current data disk to gzipped kwsparse bytes, or null if none.
 *  Also returns the disk identity (uid, gen) for OPFS disks that can't be exported directly. */
async function exportDataDiskBytes(vm: any): Promise<{ bytes: Uint8Array | null; identity?: { identity: string; gen: number; uid: string } }> {
	// Check if this is a WorkerKernel (has exportDisk method and disks getter)
	const isWorkerKernel = vm && typeof vm.exportDisk === "function" && Array.isArray(vm.disks);
	
	if (isWorkerKernel) {
		console.log("[snapshot] exportDataDiskBytes: WorkerKernel detected, vm.disks=", vm.disks.map((d: any) => ({ index: d.index, kind: d.kind, persistent: d.persistent, backend: d.backend, size: d.size })));
		
		// Find the data disk index (kind === "data" and persistent)
		const dataDisk = vm.disks.find((d: any) => d.kind === "data" && d.persistent);
		if (dataDisk) {
			console.log("[snapshot] exportDataDiskBytes: found data disk at index", dataDisk.index, "backend=", dataDisk.backend);
			try {
				console.log("[snapshot] exportDataDiskBytes: calling vm.exportDisk(", dataDisk.index, ")...");
				const { parts } = await vm.exportDisk(dataDisk.index);
				console.log("[snapshot] exportDataDiskBytes: exportDisk returned", parts?.length ?? 0, "parts");
				if (parts && parts.length > 0) {
					const blob = await gzipBlob(parts);
					const result = new Uint8Array(await blob.arrayBuffer());
					console.log("[snapshot] exportDataDiskBytes: gzipped disk data =", result.length, "bytes");
					return { bytes: result };
				}
				console.log("[snapshot] exportDataDiskBytes: exportDisk returned empty parts");
			} catch (e) {
				console.warn("[snapshot] exportDataDiskBytes: WorkerKernel exportDisk failed:", e);
				// Fall through to identity-only fallback
			}
		} else {
			console.log("[snapshot] exportDataDiskBytes: no persistent data disk found in WorkerKernel");
		}
		
		// Fallback: try to read identity from IndexedDB fence
		console.log("[snapshot] exportDataDiskBytes: falling back to IndexedDB fence identity");
		const identityInfo = await readDataDiskIdentity();
		if (identityInfo) {
			console.log("[snapshot] exportDataDiskBytes: using OPFS disk identity:", identityInfo);
			return { bytes: null, identity: identityInfo };
		}
		return { bytes: null };
	}
	
	// Inline kernel path (IndexedDB CowDisk)
	const disk = KW.dataDisk ?? vm.disks?.find((d: any) => d.persistent || d.kind === "data");
	console.log("[snapshot] exportDataDiskBytes: KW.dataDisk=", !!KW.dataDisk, "vm.disks=", vm.disks?.map((d: any) => ({ kind: d.kind, persistent: d.persistent, size: d.size })));
	
	// If we have a direct disk handle (IndexedDB), export normally
	if (disk && typeof disk.exportParts === "function") {
		try {
			console.log("[snapshot] exportDataDiskBytes: calling disk.exportParts()...");
			const { parts } = await disk.exportParts();
			console.log("[snapshot] exportDataDiskBytes: exportParts returned", parts.length, "parts");
			const blob = await gzipBlob(parts);
			const result = new Uint8Array(await blob.arrayBuffer());
			console.log("[snapshot] exportDataDiskBytes: gzipped disk data =", result.length, "bytes");
			return { bytes: result };
		} catch (e) {
			console.warn("Failed to export data disk for snapshot:", e);
			return { bytes: null };
		}
	}
	
	// No direct disk handle (OPFS in worker): try to read identity from IndexedDB fence
	console.log("[snapshot] exportDataDiskBytes: no direct disk handle, reading identity from IndexedDB fence");
	const identityInfo = await readDataDiskIdentity();
	if (identityInfo) {
		console.log("[snapshot] exportDataDiskBytes: using OPFS disk identity:", identityInfo);
		return { bytes: null, identity: identityInfo };
	}
	
	console.log("[snapshot] exportDataDiskBytes: no exportable data disk found");
	return { bytes: null };
}

/** Import gzipped kwsparse bytes into the data disk store, then fix up
 *  the store's write generation and uid to match the snapshot's disk entry
 *  so that snapshotDiskMismatch() passes on restore. */
async function importDataDiskBytes(
	bytes: Uint8Array,
	expectedGen: number | null,
	expectedUid: string | null,
): Promise<void> {
	const backend = (KW.config as any)?.datastore ?? "idb";
	console.log("[snapshot] importDataDiskBytes: backend=", backend, "expectedGen=", expectedGen, "expectedUid=", expectedUid, "bytes=", bytes.length);
	if (backend !== "idb") {
		// OPFS backend: import and accept that gen/uid may not match.
		// Falls back to IDB import if OPFS is unavailable (e.g. inline page,
		// where FileSystemSyncAccessHandle is not accessible).
		try {
			console.log("[snapshot] importDataDiskBytes: OPFS backend, calling importDataDisk...");
			await importDataDisk(bytes, { backend: "opfs" });
			console.log("[snapshot] importDataDiskBytes: OPFS importDataDisk completed");
			return;
		} catch (e: any) {
			console.warn("[snapshot] importDataDiskBytes: OPFS import failed, falling back to IDB:", e.message);
		}
	}
	// Decode to get the size for the store identity.
	const img = decodeKwsparse(await gunzipIfNeeded(bytes));
	console.log("[snapshot] importDataDiskBytes: decoded kwsparse, size=", img.size, "indices=", img.indices.length);
	const { store, identity } = dataDiskStore(img.size, { name: "kwdata", version: "v1" });
	console.log("[snapshot] importDataDiskBytes: store identity=", identity);
	try {
		await importDataDisk(bytes, { backend: "idb" });
		console.log("[snapshot] importDataDiskBytes: importDataDisk completed");
		// Reopen the store and fix up gen and uid to match the snapshot.
		await store.open(identity, { onMismatch: "clear", write: true });
		const meta = await store.meta();
		console.log("[snapshot] importDataDiskBytes: store meta before fixup:", meta);
		if (expectedGen !== null) await store.setMeta(expectedGen);
		if (expectedUid !== null) await store.setMeta(undefined, expectedUid);
		const meta2 = await store.meta();
		console.log("[snapshot] importDataDiskBytes: store meta after fixup:", meta2);
	} finally {
		await store.close();
	}
}

/** Fetch with fallback: try configured API first, fall back to relative /api. */
async function fetchSnapshot(url: string, options?: RequestInit): Promise<Response> {
	const res = await fetch(url, { ...options, cache: "no-store" });
	if (res.ok) return res;
	// If the configured API URL fails,
	// fall back to relative URL on the current origin.
	if (url.startsWith("http")) {
		const relUrl = url.replace(/^https?:\/\/[^/]+/, "");
		const res2 = await fetch(relUrl, { ...options, cache: "no-store" });
		if (res2.ok) return res2;
	}
	return res;
}

/** List all snapshots stored on the server. */
export async function snapshotList(): Promise<SnapshotInfo[]> {
	const res = await fetchSnapshot(`${SNAPSHOT_API}/snapshots`);
	if (!res.ok) throw new Error(`Snapshot list failed: ${res.status}`);
	// Check response text BEFORE parsing JSON - catch HTML error pages early
	const text = await res.text().catch(() => "");
	if (text.startsWith("<!doctype") || text.includes("<html")) {
		throw new Error(
			`Snapshot list failed: Server returned HTML error page instead of JSON. This usually means S3 configuration is incorrect. Details: ${text.substring(0, 200)}`
		);
	}
	// Now safe to parse JSON
	let data;
	try {
		data = JSON.parse(text);
	} catch (e) {
		throw new Error(`Snapshot list failed: Invalid JSON response from server. Details: ${text.substring(0, 200)}`);
	}
	if (data.debug) {
		console.log("[snapshot] snapshotList debug:", JSON.stringify(data.debug));
	}
	if (data.error) {
		console.log("[snapshot] snapshotList error:", data.error);
	}
	return data.snapshots || data;
}

// Snapshot ID must be alphanumeric with dashes only — prevents path traversal
const SNAPSHOT_ID_RE = /^[a-zA-Z0-9-]+$/;

/** Delete a snapshot from S3 storage by ID. */
export async function snapshotDelete(id: string): Promise<void> {
	if (!id || !SNAPSHOT_ID_RE.test(id)) {
		throw new Error("Invalid snapshot ID");
	}
	console.log("[snapshot] Frontend: DELETE request for id:", id);
	const res = await fetchSnapshot(`${SNAPSHOT_API}/snapshots/${id}`, {
		method: "DELETE",
	});
	console.log("[snapshot] Frontend: DELETE response status:", res.status, res.ok);
	const text = await res.text().catch(() => "");
	console.log("[snapshot] Frontend: DELETE response body:", text);
	// Check for HTML error pages before parsing JSON
	if (text.startsWith("<!doctype") || text.includes("<html")) {
		throw new Error(`Snapshot delete failed: Server returned HTML error page instead of JSON. This usually means the DELETE endpoint route is missing or misconfigured. Status: ${res.status}`);
	}
	if (!res.ok) {
		throw new Error(`Snapshot delete failed: ${res.status} - ${text}`);
	}
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error(`Snapshot delete failed: Invalid response - ${text}`);
	}
	console.log("[snapshot] Frontend: DELETE parsed response:", data);
	if (!data.success) {
		throw new Error(`Snapshot delete failed: ${data.error || data.message}`);
	}
}

/** Get a presigned PUT URL for uploading a new snapshot. Returns { id, url }. */
export async function snapshotCreateUrl(label: string): Promise<{ id: string; url: string }> {
	const res = await fetchSnapshot(`${SNAPSHOT_API}/snapshots`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ label }),
	});
	if (!res.ok) {
		const text = await res.text().catch(() => "");
		throw new Error(`Snapshot create failed: ${res.status} ${text}`);
	}
	// Check response text BEFORE parsing JSON - catch HTML error pages early
	const text = await res.text().catch(() => "");
	if (text.startsWith("<!doctype") || text.includes("<html")) {
		throw new Error(
			`Snapshot create failed: Server returned HTML error page instead of JSON. This usually means S3 configuration is incorrect. Details: ${text.substring(0, 200)}`
		);
	}
	// Now safe to parse JSON
	let data: { id: string; url: string };
	try {
		data = JSON.parse(text);
	} catch (e) {
		throw new Error(`Snapshot create failed: Invalid JSON response from server. Details: ${text.substring(0, 200)}`);
	}
	// Validate response has required fields
	if (!data.id || !data.url) {
		throw new Error(`Snapshot create failed: Server response missing id or url: ${JSON.stringify(data)}`);
	}
	return data;
}

/** Get a presigned GET URL for downloading a snapshot. */
export async function snapshotGetUrl(id: string): Promise<string> {
	const res = await fetchSnapshot(`${SNAPSHOT_API}/snapshots/${id}/url`);
	if (!res.ok) throw new Error(`Snapshot URL failed: ${res.status}`);
	// Check response text BEFORE parsing JSON - catch HTML error pages early
	const text = await res.text().catch(() => "");
	if (text.startsWith("<!doctype") || text.includes("<html")) {
		throw new Error(
			`Snapshot URL failed: Server returned HTML error page instead of JSON. This usually means S3 configuration is incorrect. Details: ${text.substring(0, 200)}`
		);
	}
	// Now safe to parse JSON
	let data: { url: string };
	try {
		data = JSON.parse(text);
	} catch (e) {
		throw new Error(`Snapshot URL failed: Invalid JSON response from server. Details: ${text.substring(0, 200)}`);
	}
	return data.url;
}

/** Create a snapshot from a running VM: park the guest, serialize state,
 *  bundle with the data disk, upload to S3 via multipart chunked upload,
 *  and return snapshot metadata.
 *
 *  @param onProgress - optional callback (loaded, total) called during upload
 *  @param parallelUploads - number of parallel upload streams (default 1)
 */
export async function snapshotCreate(
	vm: any,
	label: string,
	onProgress?: (loaded: number, total: number) => void,
	parallelUploads?: number,
): Promise<SnapshotInfo> {
	console.log("[snapshot] snapshotCreate: starting, label=", label);
	// Park the VM and capture its full state (CPU, memory, devices)
	const t0 = performance.now();
	const snap = await vm.snapshot({ stop: false });
	console.log("[snapshot] snapshotCreate: vm.snapshot() completed in", Math.round(performance.now() - t0), "ms, snap.disks=", snap.disks?.length ?? 0, "disks");
	for (const d of snap.disks ?? []) {
		console.log("[snapshot] snapshotCreate: disk[", d.name, "]: identity=", d.identity, "gen=", d.gen, "overlay=", d.overlay ? d.overlay.size : 0, "blocks");
	}
	const snapshotBytes = encodeSnapshot(snap);
	console.log("[snapshot] snapshotCreate: encodeSnapshot produced", snapshotBytes.length, "bytes");

	// Export the data disk to bundle with the snapshot
	const exportStart = performance.now();
	let diskBytes: Uint8Array | null = null;
	let diskIdentity: { identity: string; gen: number; uid: string } | null = null;
	try {
		const result = await exportDataDiskBytes(vm);
		diskBytes = result.bytes;
		diskIdentity = result.identity ?? null;
	} catch (e) {
		console.warn("Data disk export failed, snapshot will not include disk data:", e);
	}
	const exportMs = Math.round(performance.now() - exportStart);
	console.log("[snapshot] snapshotCreate: data disk export in", exportMs, "ms, diskBytes=", diskBytes?.length ?? 0, "bytes");

	const bundleStart = performance.now();
	const bundle = bundleSnapshot(snapshotBytes, diskBytes, diskIdentity);
	const bundleMs = Math.round(performance.now() - bundleStart);
	console.log("[snapshot] snapshotCreate: bundleSnapshot in", bundleMs, "ms, snapBytes=", snapshotBytes.length, "diskBytes=", diskBytes?.length ?? 0, "total=", bundle.length, "bytes");

	// Get a presigned PUT URL from the server (creates the snapshot entry)
	const { id } = await snapshotCreateUrl(label);
	console.log("[snapshot] snapshotCreate: got presigned PUT URL, id=", id);

	// Initiate multipart upload for chunked transfer
	const initStart = performance.now();
	const initRes = await fetch(`${SNAPSHOT_API}/snapshots/${id}/multipart/init`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ totalParts: Math.ceil(bundle.length / (5 * 1024 * 1024)) }),
	});
	const initMs = Math.round(performance.now() - initStart);
	// Check response text BEFORE parsing JSON - catch HTML error pages early
	const initText = await initRes.text().catch(() => "");
	if (!initRes.ok || (initText.startsWith("<!doctype") || initText.includes("<html"))) {
		throw new Error(
			`Snapshot multipart init failed: Server returned HTML error page instead of JSON. This usually means S3 configuration is incorrect. Details: ${initText.substring(0, 200)}`
		);
	}
	// Now safe to parse JSON
	let initData: { uploadId: string; partUrls: string[] };
	try {
		initData = JSON.parse(initText);
	} catch (e) {
		throw new Error(`Snapshot multipart init failed: Invalid JSON response from server. Details: ${initText.substring(0, 200)}`);
	}
	console.log("[snapshot] snapshotCreate: multipart init in", initMs, "ms, uploadId=", initData.uploadId, "parts=", initData.partUrls.length, "bundle=", bundle.length, "bytes");

	// Upload parts with configurable parallelism
	const CHUNK_SIZE = 5 * 1024 * 1024; // 5MB per part
	const totalParts = Math.ceil(bundle.length / CHUNK_SIZE);
	const completedParts: { partNumber: number; etag: string }[] = [];
	const MAX_RETRIES = 3; // retry failed parts up to 3 times
	const parallel = Math.max(1, Math.min(parallelUploads ?? 1, totalParts));
	// Track actual bytes uploaded per part so progress stays monotonic
	// with parallel uploads (parts complete out of order).
	const partBytesLoaded: number[] = new Array(totalParts).fill(0);
	// Track per-part start times for duration/throughput logging.
	const partStartTimes: number[] = new Array(totalParts).fill(0);

	const reportProgress = () => {
		if (!onProgress) return;
		let loaded = 0;
		for (let i = 0; i < totalParts; i++) loaded += partBytesLoaded[i];
		onProgress(Math.min(loaded, bundle.length), bundle.length);
	};

	const uploadPart = async (i: number, retryCount = 0): Promise<void> => {
		// Reset per-part progress on retry so partial progress from a failed
		// attempt isn't double-counted.
		partBytesLoaded[i] = 0;
		reportProgress();
		const start = i * CHUNK_SIZE;
		const end = Math.min(start + CHUNK_SIZE, bundle.length);
		const chunk = bundle.slice(start, end);
		const partNumber = i + 1;
		const partUrl = initData.partUrls[i];

		partStartTimes[i] = performance.now();

		console.log("[snapshot] snapshotCreate: uploading part", partNumber, "/", totalParts, "size=", chunk.length, "bytes", "retry=", retryCount);

		await new Promise<void>((resolve, reject) => {
			const xhr = new XMLHttpRequest();
			xhr.open("PUT", partUrl);
			xhr.setRequestHeader("content-type", "application/octet-stream");

			xhr.upload.onprogress = (e) => {
				if (e.lengthComputable) {
					partBytesLoaded[i] = e.loaded;
					reportProgress();
				}
			};

			xhr.onload = () => {
				const elapsedMs = Math.round(performance.now() - partStartTimes[i]);
				if (xhr.status >= 200 && xhr.status < 300) {
					const etag = xhr.getResponseHeader("ETag")?.trim();
					if (!etag) {
						reject(new Error(`Part ${partNumber} missing ETag`));
						return;
					}
					// Part fully uploaded: mark its full chunk size as loaded
					partBytesLoaded[i] = chunk.byteLength;
					reportProgress();
					// S3 expects ETag WITH quotes in CompleteMultipartUpload
					completedParts.push({ partNumber, etag });
					const mbps = ((chunk.byteLength / 1048576) / (elapsedMs / 1000)).toFixed(2);
					console.log("[snapshot] snapshotCreate: part", partNumber, "uploaded in", elapsedMs, "ms, etag=", etag, "throughput=", mbps, "MiB/s");
					resolve();
				} else {
					console.warn("[snapshot] snapshotCreate: part", partNumber, "upload failed after", elapsedMs, "ms: HTTP", xhr.status);
					reject(new Error(`Part ${partNumber} upload failed: ${xhr.status}`));
				}
			};

			xhr.onerror = () => {
				const elapsedMs = Math.round(performance.now() - partStartTimes[i]);
				console.warn("[snapshot] snapshotCreate: part", partNumber, "network error after", elapsedMs, "ms");
				reject(new Error(`Part ${partNumber} upload network error`));
			};
			xhr.ontimeout = () => {
				const elapsedMs = Math.round(performance.now() - partStartTimes[i]);
				console.warn("[snapshot] snapshotCreate: part", partNumber, "timeout after", elapsedMs, "ms");
				reject(new Error(`Part ${partNumber} upload timeout`));
			};
			xhr.timeout = 300000; // 5 minutes per part

			// Convert Uint8Array to Blob for reliable S3 PUT upload
			const blob = new Blob([chunk]);

			xhr.send(blob);
		});
	};

	// Upload parts with retry
	const uploadWithRetry = async (i: number): Promise<void> => {
		let lastError: Error | null = null;
		for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
			try {
				await uploadPart(i, attempt);
				return;
			} catch (e: any) {
				lastError = e;
				const elapsedMs = Math.round(performance.now() - partStartTimes[i]);
				console.warn(`[snapshot] snapshotCreate: part ${i + 1} attempt ${attempt + 1} failed after ${elapsedMs} ms:`, e.message);
				if (attempt < MAX_RETRIES) {
					// Brief delay before retry
					await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
				}
			}
		}
		throw lastError!;
	};

	// Parallel upload worker pool
	const queue = Array.from({ length: totalParts }, (_, i) => i);
	const running = new Set<Promise<void>>();

	const processQueue = async (): Promise<void> => {
		while (queue.length > 0) {
			const i = queue.shift()!;
			const p = uploadWithRetry(i).then(() => {
				running.delete(p);
				console.log("[snapshot] snapshotCreate: part", i + 1, "of", totalParts, "uploaded");
			});
			running.add(p);
			// Wait if we've reached parallel limit
			if (running.size >= parallel) {
				await Promise.race(running);
			}
		}
		// Wait for all remaining uploads
		await Promise.all(running);
	};

	console.log("[snapshot] snapshotCreate: starting parallel upload with", parallel, "streams");
	const uploadStart = performance.now();
	await processQueue();
	const uploadMs = Math.round(performance.now() - uploadStart);
	const avgMbps = ((bundle.length / 1048576) / (uploadMs / 1000)).toFixed(2);
	console.log("[snapshot] snapshotCreate: all parts uploaded in", uploadMs, "ms, avg=", avgMbps, "MiB/s");

	const { uploadId } = initData;

	// Complete multipart upload
	const completeStart = performance.now();
	const completeRes = await fetch(`${SNAPSHOT_API}/snapshots/${id}/multipart/complete`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ uploadId, parts: completedParts }),
	});
	const completeMs = Math.round(performance.now() - completeStart);
	if (!completeRes.ok) {
		const body = await completeRes.text().catch(() => "");
		// Try to abort the multipart upload on failure
		try {
			await fetch(`${SNAPSHOT_API}/snapshots/${id}/multipart/abort`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ uploadId }),
			});
		} catch {} // ignore abort errors
		throw new Error(`Snapshot multipart complete failed: ${completeRes.status} ${body}`);
	}

	console.log("[snapshot] snapshotCreate: multipart upload complete, status=", completeRes.status, "in", completeMs, "ms");
	onProgress?.(bundle.length, bundle.length);
	return { id, label, createdAt: new Date().toISOString(), size: bundle.length };
}

/** Download a snapshot bundle from S3, import the data disk if present,
 *  fix up the data disk store's metadata to match the snapshot, and return
 *  the decoded KernelSnapshot with its disk entries intact.
 *  @param onProgress - optional step description callback ("Requesting download…", etc.) */
export async function snapshotRestore(id: string, onProgress?: (step: string) => void): Promise<{ snap: KernelSnapshot; diskIdentity?: { identity: string; gen: number; uid: string } | null }> {
	console.log("[snapshot] snapshotRestore: starting, id=", id);
	onProgress?.("Requesting snapshot download URL…");
	const getUrl = await snapshotGetUrl(id);
	console.log("[snapshot] snapshotRestore: got presigned GET URL");
	onProgress?.("Downloading snapshot bundle…");
	const res = await fetch(getUrl, { cache: "no-store" });
	if (!res.ok) throw new Error(`Snapshot download failed: ${res.status}`);
	const bundle = new Uint8Array(await res.arrayBuffer());
	console.log("[snapshot] snapshotRestore: downloaded bundle =", bundle.length, "bytes");
	onProgress?.(`Decoding snapshot (${(bundle.length / 1048576).toFixed(1)} MiB)…`);
	const { snapBytes, diskBytes, diskIdentity } = unbundleSnapshot(bundle);

	// Decode the snapshot first so we can read its disk metadata.
	const snap = decodeSnapshot(snapBytes);
	console.log("[snapshot] snapshotRestore: decodeSnapshot completed, snap.disks=", snap.disks?.length ?? 0, "disks");
	for (const d of snap.disks ?? []) {
		console.log("[snapshot] snapshotRestore: disk[", d.name, "]: identity=", d.identity, "gen=", d.gen, "overlay=", d.overlay ? d.overlay.size : 0, "blocks");
	}

	// Import the data disk if the snapshot contains one.
	// Find the data disk (not the distro) - it's the one with "store" in identity.
	const dataDisk = snap.disks?.find(d => d.identity.startsWith("store "));
	if (diskBytes && dataDisk) {
		// Parse the uid from the snapshot's disk identity string:
		// "store kwdisk:kwdata-v1 kwdata-v1 size=<N> bs=4096 uid=<uid>"
		const uidMatch = dataDisk.identity.match(/uid=([0-9a-f]+)$/);
		const expectedUid = uidMatch ? uidMatch[1]! : null;
		const expectedGen = typeof dataDisk.gen === "number" ? dataDisk.gen : null;
		console.log("[snapshot] snapshotRestore: importing data disk, expectedGen=", expectedGen, "expectedUid=", expectedUid);
		onProgress?.("Importing the data disk into browser storage…");
		try {
			await importDataDiskBytes(diskBytes, expectedGen, expectedUid);
			console.log("[snapshot] snapshotRestore: data disk import completed");
			onProgress?.("Data disk imported");
		} catch (e) {
			console.warn("Data disk import failed:", e);
			onProgress?.(`Data disk import failed: ${(e as Error)?.message ?? e}`);
		}
	} else if (diskBytes) {
		console.log("[snapshot] snapshotRestore: importing data disk without snapshot metadata");
		onProgress?.("Importing the data disk into browser storage…");
		try {
			await importDataDiskBytes(diskBytes, null, null);
			console.log("[snapshot] snapshotRestore: data disk import completed");
			onProgress?.("Data disk imported");
		} catch (e) {
			console.warn("Data disk import failed:", e);
			onProgress?.(`Data disk import failed: ${(e as Error)?.message ?? e}`);
		}
	} else {
		console.log("[snapshot] snapshotRestore: no disk data in snapshot bundle");
	}

	// If we have a disk identity but no disk bytes (OPFS case), write the identity
	// to IndexedDB so the worker creates/restores the OPFS disk with the same identity.
	if (diskIdentity && !diskBytes && snap.disks?.[0]) {
		console.log("[snapshot] snapshotRestore: writing OPFS disk identity to IndexedDB:", diskIdentity);
		const { store } = dataDiskStore(0, { name: DATA_DISK_NAME, version: DATA_DISK_VERSION });
		try {
			// Write meta directly (readwrite transaction) without opening at a specific identity
			await store.putMeta({ identity: diskIdentity.identity, uid: diskIdentity.uid, gen: diskIdentity.gen });
			console.log("[snapshot] snapshotRestore: wrote IndexedDB meta identity=", diskIdentity.identity, "gen=", diskIdentity.gen, "uid=", diskIdentity.uid);
		} catch (e) {
			console.warn("[snapshot] snapshotRestore: failed to write IndexedDB meta:", e);
		} finally {
			await store.close();
		}
	}

	console.log("[snapshot] snapshotRestore: returning snap with", snap.disks?.length ?? 0, "disks", "diskIdentity=", diskIdentity);
	return { snap, diskIdentity };
}
