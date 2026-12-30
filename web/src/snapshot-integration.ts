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

/** Compute MD5 hash and return base64-encoded digest for Content-MD5 header.
 *  Pure JS implementation because crypto.subtle.digest("MD5") is not
 *  supported in all browser environments. */
async function md5Base64(data: Uint8Array): Promise<string> {
	const hash = md5(data);
	return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

/** Pure JavaScript MD5 implementation (RFC 1321). Returns Uint8Array of 16 bytes. */
function md5(data: Uint8Array): Uint8Array {
	// Convert bytes to array of 32-bit words
	const words: any[] = new Array(Math.ceil((data.length + 8) / 4) + 1).fill(0);
	for (let i = 0; i < data.length; i++) {
		words[i >>> 2] = (words[i >>> 2] ?? 0) | (data[i]! << ((i % 4) * 8));
	}
	const idx = data.length >>> 2;
	words[idx] = (words[idx] ?? 0) | (0x80 << ((data.length % 4) * 8));
	words[(((data.length + 8) >>> 6) << 4) + 14] = data.length * 8;

	let a = 1732584193;
	let b = -271733879;
	let c = -1732584194;
	let d = 271733878;

	for (let i = 0; i < words.length; i += 16) {
		const olda = a;
		const oldb = b;
		const oldc = c;
		const oldd = d;

		a = md5ff(a, b, c, d, words[i + 0]!, 7, -680876936);
		d = md5ff(d, a, b, c, words[i + 1]!, 12, -389564586);
		c = md5ff(c, d, a, b, words[i + 2]!, 17, 606105819);
		b = md5ff(b, c, d, a, words[i + 3]!, 22, -1044525330);
		a = md5ff(a, b, c, d, words[i + 4]!, 7, -176418897);
		d = md5ff(d, a, b, c, words[i + 5]!, 12, 1200080426);
		c = md5ff(c, d, a, b, words[i + 6]!, 17, -1473231341);
		b = md5ff(b, c, d, a, words[i + 7]!, 22, -45705983);
		a = md5ff(a, b, c, d, words[i + 8]!, 7, 1770035416);
		d = md5ff(d, a, b, c, words[i + 9]!, 12, -1958414417);
		c = md5ff(c, d, a, b, words[i + 10]!, 17, -42063);
		b = md5ff(b, c, d, a, words[i + 11]!, 22, -1990404162);
		a = md5ff(a, b, c, d, words[i + 12]!, 7, 1804603682);
		d = md5ff(d, a, b, c, words[i + 13]!, 12, -40341101);
		c = md5ff(c, d, a, b, words[i + 14]!, 17, -1502002290);
		b = md5ff(b, c, d, a, words[i + 15]!, 22, 1236535329);

		a = md5gg(a, b, c, d, words[i + 1]!, 5, -165796510);
		d = md5gg(d, a, b, c, words[i + 6]!, 9, -1069501632);
		c = md5gg(c, d, a, b, words[i + 11]!, 14, 643717713);
		b = md5gg(b, c, d, a, words[i + 0]!, 20, -373897302);
		a = md5gg(a, b, c, d, words[i + 5]!, 5, -701558691);
		d = md5gg(d, a, b, c, words[i + 10]!, 9, 38016083);
		c = md5gg(c, d, a, b, words[i + 15]!, 14, -660478335);
		b = md5gg(b, c, d, a, words[i + 4]!, 20, -405537848);
		a = md5gg(a, b, c, d, words[i + 9]!, 5, 568446438);
		d = md5gg(d, a, b, c, words[i + 14]!, 9, -1019803690);
		c = md5gg(c, d, a, b, words[i + 3]!, 14, -187363961);
		b = md5gg(b, c, d, a, words[i + 8]!, 20, 1163531502);
		a = md5gg(a, b, c, d, words[i + 13]!, 5, -144148119);
		d = md5gg(d, a, b, c, words[i + 2]!, 9, -51403784);
		c = md5gg(c, d, a, b, words[i + 7]!, 14, 1735328473);
		b = md5gg(b, c, d, a, words[i + 12]!, 20, -1926607734);

		a = md5hh(a, b, c, d, words[i + 5]!, 4, -378558);
		d = md5hh(d, a, b, c, words[i + 8]!, 11, -2022574463);
		c = md5hh(c, d, a, b, words[i + 11]!, 16, 1839030562);
		b = md5hh(b, c, d, a, words[i + 14]!, 23, -35309556);
		a = md5hh(a, b, c, d, words[i + 1]!, 4, -1530992060);
		d = md5hh(d, a, b, c, words[i + 4]!, 11, 1272893353);
		c = md5hh(c, d, a, b, words[i + 7]!, 16, -155497632);
		b = md5hh(b, c, d, a, words[i + 10]!, 23, -1094730640);
		a = md5hh(a, b, c, d, words[i + 13]!, 4, 681279174);
		d = md5hh(d, a, b, c, words[i + 0]!, 11, -358537222);
		c = md5hh(c, d, a, b, words[i + 3]!, 16, -722521979);
		b = md5hh(b, c, d, a, words[i + 6]!, 23, 76029189);
		a = md5hh(a, b, c, d, words[i + 9]!, 4, -640364487);
		d = md5hh(d, a, b, c, words[i + 12]!, 11, -421815835);
		c = md5hh(c, d, a, b, words[i + 15]!, 16, 530742520);
		b = md5hh(b, c, d, a, words[i + 2]!, 23, -995338651);

		a = md5ii(a, b, c, d, words[i + 0]!, 6, -198630844);
		d = md5ii(d, a, b, c, words[i + 7]!, 10, 1126891415);
		c = md5ii(c, d, a, b, words[i + 14]!, 15, -1416354905);
		b = md5ii(b, c, d, a, words[i + 5]!, 21, -57434055);
		a = md5ii(a, b, c, d, words[i + 12]!, 6, 1700485571);
		d = md5ii(d, a, b, c, words[i + 3]!, 10, -1894986606);
		c = md5ii(c, d, a, b, words[i + 10]!, 15, -1051523);
		b = md5ii(b, c, d, a, words[i + 1]!, 21, -2054922799);
		a = md5ii(a, b, c, d, words[i + 8]!, 6, 1873313359);
		d = md5ii(d, a, b, c, words[i + 15]!, 10, -30611744);
		c = md5ii(c, d, a, b, words[i + 6]!, 15, 1560508040);
		b = md5ii(b, c, d, a, words[i + 13]!, 21, -1060507172);
		a = md5ii(a, b, c, d, words[i + 4]!, 6, 643717713);
		d = md5ii(d, a, b, c, words[i + 11]!, 10, -373897302);
		c = md5ii(c, d, a, b, words[i + 2]!, 15, -701558691);
		b = md5ii(b, c, d, a, words[i + 9]!, 21, 38016083);

		a = (olda + a) | 0;
		b = (oldb + b) | 0;
		c = (oldc + c) | 0;
		d = (oldd + d) | 0;
	}

	const result = new Uint8Array(16);
	const vals = [a, b, c, d];
	for (let i = 0; i < 4; i++) {
		result[i * 4] = vals[i]! & 0xff;
		result[i * 4 + 1] = (vals[i]! >>> 8) & 0xff;
		result[i * 4 + 2] = (vals[i]! >>> 16) & 0xff;
		result[i * 4 + 3] = (vals[i]! >>> 24) & 0xff;
	}
	return result;
}

function md5ff(a: number, b: number, c: number, d: number, x: number, s: number, ac: number): number {
	return md5add((a + ((b & c) | (~b & d)) + x + ac) | 0, s, b);
}

function md5gg(a: number, b: number, c: number, d: number, x: number, s: number, ac: number): number {
	return md5add((a + ((b & d) | (c & ~d)) + x + ac) | 0, s, b);
}

function md5hh(a: number, b: number, c: number, d: number, x: number, s: number, ac: number): number {
	return md5add((a + (b ^ c ^ d) + x + ac) | 0, s, b);
}

function md5ii(a: number, b: number, c: number, d: number, x: number, s: number, ac: number): number {
	return md5add((a + (c ^ (b | ~d)) + x + ac) | 0, s, b);
}

function md5add(a: number, s: number, b: number): number {
	return ((a << s) | (a >>> (32 - s))) + b | 0;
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
