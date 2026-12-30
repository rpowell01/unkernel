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
import { gzipBlob } from "../../js/core/kwsparse.ts";
import { importDataDisk } from "../../js/web/disk.ts";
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
	return { snapBytes, diskBytes };
}

/** Export the current data disk to gzipped kwsparse bytes, or null if none. */
async function exportDataDiskBytes(vm: any): Promise<Uint8Array | null> {
	const disk = KW.dataDisk ?? vm.disks?.find((d: any) => d.persistent || d.kind === "data");
	if (!disk || typeof disk.exportParts !== "function") return null;
	try {
		const { parts } = await disk.exportParts();
		const blob = await gzipBlob(parts);
		return new Uint8Array(await blob.arrayBuffer());
	} catch (e) {
		console.warn("Failed to export data disk for snapshot:", e);
		return null;
	}
}

/** Import gzipped kwsparse bytes into the data disk store. */
async function importDataDiskBytes(bytes: Uint8Array): Promise<void> {
	const backend = (KW.config as any)?.datastore ?? "idb";
	await importDataDisk(bytes, { backend: backend as "idb" | "opfs" });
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
	// Park the VM and capture its full state (CPU, memory, devices)
	const snap = await vm.snapshot({ stop: true });
	const snapshotBytes = encodeSnapshot(snap);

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

	// Upload the snapshot bundle directly to S3
	const res = await fetch(putUrl, {
		method: "PUT",
		body: bundle as unknown as BodyInit,
		headers: { "content-type": "application/octet-stream" },
	});
	if (!res.ok) {
		const body = await res.text().catch(() => "");
		throw new Error(`Snapshot upload failed: ${res.status} ${body}`);
	}

	return { id, label, createdAt: new Date().toISOString(), size: bundle.length };
}

/** Download a snapshot bundle from S3, import the data disk if present,
 *  and return the decoded KernelSnapshot. */
export async function snapshotRestore(id: string): Promise<KernelSnapshot> {
	const getUrl = await snapshotGetUrl(id);
	const res = await fetch(getUrl, { cache: "no-store" });
	if (!res.ok) throw new Error(`Snapshot download failed: ${res.status}`);
	const bundle = new Uint8Array(await res.arrayBuffer());
	const { snapBytes, diskBytes } = unbundleSnapshot(bundle);

	// Import the data disk if the snapshot contains one
	if (diskBytes) {
		try {
			await importDataDiskBytes(diskBytes);
		} catch (e) {
			console.warn("Data disk import failed:", e);
		}
	}

	return decodeSnapshot(snapBytes);
}
