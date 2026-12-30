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
import { dataDiskStore, importDataDisk } from "../../js/web/disk.ts";
import { KW } from "./kw.ts";

const SNAPSHOT_API = typeof __VITE_SNAPSHOT_API__ !== "undefined" && __VITE_SNAPSHOT_API__ !== "" ? __VITE_SNAPSHOT_API__ : "/api";

export interface SnapshotInfo {
	id: string;
	label: string;
	createdAt: string;
	size: number;
}

/** Bundle format: [4 bytes: snapshot length BE][snapshot bytes][4 bytes: disk length BE][disk bytes] */
function bundleSnapshot(snapBytes: Uint8Array, diskBytes: Uint8Array | null): Uint8Array {
	const snapLen = snapBytes.length;
	const diskLen = diskBytes ? diskBytes.length : 0;
	const out = new Uint8Array(4 + snapLen + 4 + diskLen);
	let off = 0;
	out.set(new Uint8Array([(snapLen >>> 24) & 0xff, (snapLen >>> 16) & 0xff, (snapLen >>> 8) & 0xff, snapLen & 0xff]), off);
	off += 4;
	out.set(snapBytes, off);
	off += snapLen;
	out.set(new Uint8Array([(diskLen >>> 24) & 0xff, (diskLen >>> 16) & 0xff, (diskLen >>> 8) & 0xff, diskLen & 0xff]), off);
	off += 4;
	if (diskBytes) out.set(diskBytes, off);
	console.log("[snapshot] bundleSnapshot: snapBytes=", snapLen, "bytes, diskBytes=", diskLen ?? 0, "bytes, total=", out.length, "bytes");
	return out;
}

function unbundleSnapshot(bundle: Uint8Array): { snapBytes: Uint8Array; diskBytes: Uint8Array | null } {
	if (bundle.length < 8) throw new Error("Invalid snapshot bundle: too short");
	let off = 0;
	const snapLen = (bundle[off]! << 24) | (bundle[off + 1]! << 16) | (bundle[off + 2]! << 8) | bundle[off + 3]!;
	off += 4;
	const snapBytes = bundle.slice(off, off + snapLen);
	off += snapLen;
	const diskLen = (bundle[off]! << 24) | (bundle[off + 1]! << 16) | (bundle[off + 2]! << 8) | bundle[off + 3]!;
	off += 4;
	let diskBytes: Uint8Array | null = null;
	if (diskLen > 0) diskBytes = bundle.slice(off, off + diskLen);
	console.log("[snapshot] unbundleSnapshot: total=", bundle.length, "bytes, snapBytes=", snapLen, "bytes, diskBytes=", diskLen ?? 0, "bytes");
	return { snapBytes, diskBytes };
}

/** Export the current data disk to gzipped kwsparse bytes, or null if none. */
async function exportDataDiskBytes(vm: any): Promise<Uint8Array | null> {
	const disk = KW.dataDisk ?? vm.disks?.find((d: any) => d.persistent || d.kind === "data");
	console.log("[snapshot] exportDataDiskBytes: KW.dataDisk=", !!KW.dataDisk, "vm.disks=", vm.disks?.map((d: any) => ({ kind: d.kind, persistent: d.persistent, size: d.size })));
	if (!disk || typeof disk.exportParts !== "function") {
		console.log("[snapshot] exportDataDiskBytes: no exportable data disk found");
		return null;
	}
	try {
		console.log("[snapshot] exportDataDiskBytes: calling disk.exportParts()...");
		const { parts } = await disk.exportParts();
		console.log("[snapshot] exportDataDiskBytes: exportParts returned", parts.length, "parts");
		const blob = await gzipBlob(parts);
		const result = new Uint8Array(await blob.arrayBuffer());
		console.log("[snapshot] exportDataDiskBytes: gzipped disk data =", result.length, "bytes");
		return result;
	} catch (e) {
		console.warn("Failed to export data disk for snapshot:", e);
		return null;
	}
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
		console.log("[snapshot] importDataDiskBytes: OPFS backend, calling importDataDisk...");
		await importDataDisk(bytes, { backend: "opfs" });
		console.log("[snapshot] importDataDiskBytes: OPFS importDataDisk completed");
		return;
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
 *  bundle with the data disk, upload to S3, and return snapshot metadata. */
export async function snapshotCreate(vm: any, label: string): Promise<SnapshotInfo> {
	console.log("[snapshot] snapshotCreate: starting, label=", label);
	// Park the VM and capture its full state (CPU, memory, devices)
	const t0 = performance.now();
	const snap = await vm.snapshot({ stop: true });
	console.log("[snapshot] snapshotCreate: vm.snapshot() completed in", Math.round(performance.now() - t0), "ms, snap.disks=", snap.disks?.length ?? 0, "disks");
	for (const d of snap.disks ?? []) {
		console.log("[snapshot] snapshotCreate: disk[", d.name, "]: identity=", d.identity, "gen=", d.gen, "overlay=", d.overlay ? d.overlay.size : 0, "blocks");
	}
	const snapshotBytes = encodeSnapshot(snap);
	console.log("[snapshot] snapshotCreate: encodeSnapshot produced", snapshotBytes.length, "bytes");

	// Export the data disk to bundle with the snapshot
	let diskBytes: Uint8Array | null = null;
	try {
		diskBytes = await exportDataDiskBytes(vm);
	} catch (e) {
		console.warn("Data disk export failed, snapshot will not include disk data:", e);
	}

	const bundle = bundleSnapshot(snapshotBytes, diskBytes);

	// Get a presigned PUT URL from the server
	const { id, url: putUrl } = await snapshotCreateUrl(label);
	console.log("[snapshot] snapshotCreate: got presigned PUT URL, id=", id);

	// Upload the snapshot bundle directly to S3
	console.log("[snapshot] snapshotCreate: starting PUT upload to S3, size=", bundle.length, "bytes");
	const t1 = performance.now();
	try {
		const blob = new Blob([bundle], { type: "application/octet-stream" });
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 300000); // 5 minute timeout
		const res = await fetch(putUrl, {
			method: "PUT",
			body: blob,
			headers: { "content-type": "application/octet-stream" },
			signal: controller.signal,
		});
		clearTimeout(timeout);
		const ms = performance.now() - t1;
		console.log("[snapshot] snapshotCreate: PUT upload completed in", Math.round(ms), "ms, status=", res.status);
		if (!res.ok) {
			const body = await res.text().catch(() => "");
			throw new Error(`Snapshot upload failed: ${res.status} ${body}`);
		}
		console.log("[snapshot] snapshotCreate: upload completed, status=", res.status);
	} catch (e: any) {
		const ms = performance.now() - t1;
		console.error("[snapshot] snapshotCreate: PUT upload failed after", Math.round(ms), "ms:", e);
		throw e;
	}

	return { id, label, createdAt: new Date().toISOString(), size: bundle.length };
}

/** Download a snapshot bundle from S3, import the data disk if present,
 *  fix up the data disk store's metadata to match the snapshot, and return
 *  the decoded KernelSnapshot with its disk entries intact. */
export async function snapshotRestore(id: string): Promise<KernelSnapshot> {
	console.log("[snapshot] snapshotRestore: starting, id=", id);
	const getUrl = await snapshotGetUrl(id);
	console.log("[snapshot] snapshotRestore: got presigned GET URL");
	const res = await fetch(getUrl, { cache: "no-store" });
	if (!res.ok) throw new Error(`Snapshot download failed: ${res.status}`);
	const bundle = new Uint8Array(await res.arrayBuffer());
	console.log("[snapshot] snapshotRestore: downloaded bundle =", bundle.length, "bytes");
	const { snapBytes, diskBytes } = unbundleSnapshot(bundle);

	// Decode the snapshot first so we can read its disk metadata.
	const snap = decodeSnapshot(snapBytes);
	console.log("[snapshot] snapshotRestore: decodeSnapshot completed, snap.disks=", snap.disks?.length ?? 0, "disks");
	for (const d of snap.disks ?? []) {
		console.log("[snapshot] snapshotRestore: disk[", d.name, "]: identity=", d.identity, "gen=", d.gen, "overlay=", d.overlay ? d.overlay.size : 0, "blocks");
	}

	// Import the data disk if the snapshot contains one.
	if (diskBytes && snap.disks?.[0]) {
		const disk0 = snap.disks[0]!;
		// Parse the uid from the snapshot's disk identity string:
		// "store kwdisk:kwdata-v1 kwdata-v1 size=<N> bs=4096 uid=<uid>"
		const uidMatch = disk0.identity.match(/uid=([0-9a-f]+)$/);
		const expectedUid = uidMatch ? uidMatch[1]! : null;
		const expectedGen = typeof disk0.gen === "number" ? disk0.gen : null;
		console.log("[snapshot] snapshotRestore: importing data disk, expectedGen=", expectedGen, "expectedUid=", expectedUid);
		try {
			await importDataDiskBytes(diskBytes, expectedGen, expectedUid);
			console.log("[snapshot] snapshotRestore: data disk import completed");
		} catch (e) {
			console.warn("Data disk import failed:", e);
		}
	} else if (diskBytes) {
		console.log("[snapshot] snapshotRestore: importing data disk without snapshot metadata");
		try {
			await importDataDiskBytes(diskBytes, null, null);
			console.log("[snapshot] snapshotRestore: data disk import completed");
		} catch (e) {
			console.warn("Data disk import failed:", e);
		}
	} else {
		console.log("[snapshot] snapshotRestore: no disk data in snapshot bundle");
	}

	console.log("[snapshot] snapshotRestore: returning snap with", snap.disks?.length ?? 0, "disks");
	return snap;
}
