// /api/snapshots — list, create, delete snapshots and multipart upload handlers
// Nitro file-based routing: server/snapshots.ts handles /api/snapshots and /api/snapshots/:id
import { defineEventHandler, setResponseStatus } from "h3";
import {
	S3Client,
	PutObjectCommand,
	GetObjectCommand,
	ListObjectsV2Command,
	DeleteObjectCommand,
	DeleteObjectsCommand,
	CreateMultipartUploadCommand,
	UploadPartCommand,
	CompleteMultipartUploadCommand,
	AbortMultipartUploadCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const s3 = new S3Client({
	endpoint: process.env.SNAPSHOT_S3_ENDPOINT,
	region: process.env.SNAPSHOT_S3_REGION ?? "us-east-1",
	credentials: {
		accessKeyId: process.env.SNAPSHOT_S3_ACCESS_KEY ?? "",
		secretAccessKey: process.env.SNAPSHOT_S3_SECRET_KEY ?? "",
	},
	forcePathStyle: true,
});

const BUCKET = process.env.SNAPSHOT_S3_BUCKET ?? "snapshots";
const META_PREFIX = "snapshots/";

// Snapshot ID must be alphanumeric with dashes only — prevents path traversal
const SNAPSHOT_ID_RE = /^[a-zA-Z0-9-]+$/;

// Multipart upload state: snapshotId -> { uploadId, totalParts, completedParts }
const multipartUploads = new Map<
	string,
	{ uploadId: string; totalParts: number; completedParts: number }
>();

async function readBody(event: any): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const chunks: Uint8Array[] = [];
		const req = event.node?.req || event.req;
		if (!req) {
			reject(new Error("No request object available"));
			return;
		}
		req.on("data", (chunk: Uint8Array) => chunks.push(chunk));
		req.on("end", () => {
			try {
				const text = Buffer.concat(chunks).toString();
				resolve(text ? JSON.parse(text) : {});
			} catch (e) {
				reject(e);
			}
		});
		req.on("error", reject);
	});
}

async function readSnapshotMeta(id: string): Promise<{ id: string; label: string; createdAt: string } | null> {
	const res = await s3.send(new GetObjectCommand({
		Bucket: BUCKET,
		Key: `${META_PREFIX}${id}/meta.json`,
	}));
	const text = await (res.Body as any)?.transformToString();
	return JSON.parse(text) as { id: string; label: string; createdAt: string };
}

async function writeSnapshotMeta(id: string, label: string): Promise<void> {
	await s3.send(new PutObjectCommand({
		Bucket: BUCKET,
		Key: `${META_PREFIX}${id}/meta.json`,
		Body: JSON.stringify({ id, label, createdAt: new Date().toISOString() }),
		ContentType: "application/json",
	}));
}

async function listSnapshotsFromS3(): Promise<{
	snapshots: Array<{ id: string; label: string; createdAt: string }>;
	debug: Record<string, unknown>;
}> {
	const res = await s3.send(new ListObjectsV2Command({
		Bucket: BUCKET,
		Prefix: META_PREFIX,
		Delimiter: "/",
	}));
	const prefixes = res.CommonPrefixes ?? [];
	const snapshots: Array<{ id: string; label: string; createdAt: string }> = [];
	const missingMeta: string[] = [];
	const metaErrors: Record<string, string> = {};
	for (const prefix of prefixes) {
		const key = prefix.Prefix!;
		const id = key.replace(META_PREFIX, "").replace(/\/$/, "");
		try {
			const meta = await readSnapshotMeta(id);
			if (meta) snapshots.push(meta);
			else missingMeta.push(id);
		} catch (e: any) {
			missingMeta.push(id);
			metaErrors[id] = e?.message ?? String(e);
		}
	}
	return {
		snapshots,
		debug: {
			bucket: BUCKET,
			prefix: META_PREFIX,
			keys: (res.Contents ?? []).map((o) => o.Key),
			commonPrefixes: prefixes.map((p) => p.Prefix),
			missingMeta,
			metaErrors,
		},
	};
}

async function listAllObjects(bucket: string, prefix: string): Promise<string[]> {
	const keys: string[] = [];
	let continuationToken: string | undefined;
	do {
		const listRes = await s3.send(new ListObjectsV2Command({
			Bucket: bucket,
			Prefix: prefix,
			ContinuationToken: continuationToken,
		}));
		if (listRes.Contents) {
			for (const obj of listRes.Contents) {
				if (obj.Key) keys.push(obj.Key);
			}
		}
		continuationToken = listRes.NextContinuationToken;
	} while (continuationToken);
	return keys;
}

export default defineEventHandler(async (event) => {
	const method = event.method;
	const path = event.path;

	// GET /api/snapshots — list all snapshots (metadata read from S3)
	if (method === "GET" && path === "/api/snapshots") {
		try {
			console.log("[snapshot] GET /api/snapshots - listing snapshots");
			const { snapshots, debug } = await listSnapshotsFromS3();
			console.log("[snapshot] List returning", snapshots.length, "snapshots:", snapshots.map(s => ({ id: s.id, label: s.label })));
			return { snapshots, debug };
		} catch (e: any) {
			setResponseStatus(event, 500);
			return { error: e.message || "Snapshot list failed", debug: { error: e.message } };
		}
	}

	// POST /api/snapshots — create a snapshot entry and return a presigned PUT URL
	if (method === "POST" && path === "/api/snapshots") {
		try {
			const body = await readBody(event);
			const id = crypto.randomUUID();
			const label = body?.label || `snapshot-${Date.now()}`;
			console.log("[snapshot] POST /api/snapshots - creating snapshot with label:", label, "body:", body);

			await writeSnapshotMeta(id, label);
			console.log("[snapshot] POST /api/snapshots - saved meta for id:", id, "label:", label);

			const putCommand = new PutObjectCommand({
				Bucket: BUCKET,
				Key: `snapshots/${id}/`,
			});

			const putUrl = await getSignedUrl(s3, putCommand, { expiresIn: 3600 });

			return { id, url: putUrl };
		} catch (e: any) {
			setResponseStatus(event, 500);
			return { error: e.message || "Snapshot create failed" };
		}
	}

	// DELETE /api/snapshots/:id — delete a snapshot from S3
	if (method === "DELETE" && path.startsWith("/api/snapshots/")) {
		const id = path.split("/")[3];
		console.log("[snapshot] ===== DELETE START for id:", id, "=====");
		if (!id || !SNAPSHOT_ID_RE.test(id)) {
			setResponseStatus(event, 400);
			return { success: false, error: "Invalid snapshot ID" };
		}
		try {
			// List ALL objects under the snapshot prefix (handle pagination)
			const keysToDelete = await listAllObjects(BUCKET, `${META_PREFIX}${id}/`);
			console.log("[snapshot] Total objects to delete:", keysToDelete.length);

			if (keysToDelete.length === 0) {
				console.warn("[snapshot] WARNING: No objects found for id:", id);
				setResponseStatus(event, 404);
				return { success: false, error: `No snapshot data found for ${id}` };
			}

			// Delete all objects in batches (DeleteObjectsCommand max 1000)
			console.log("[snapshot] Step 2: Starting deletion in batches");
			for (let i = 0; i < keysToDelete.length; i += 1000) {
				const batch = keysToDelete.slice(i, i + 1000);
				console.log("[snapshot] Deleting batch", Math.floor(i / 1000) + 1, "of", Math.ceil(keysToDelete.length / 1000));
				const delRes = await s3.send(new DeleteObjectsCommand({
					Bucket: BUCKET,
					Delete: {
						Objects: batch.map(key => ({ Key: key })),
					},
				}));
				console.log("[snapshot] Batch delete result:", delRes.Deleted?.length, "deleted", delRes.Errors?.length, "errors");
				if (delRes.Errors && delRes.Errors.length > 0) {
					console.error("[snapshot] Delete errors:", delRes.Errors);
				}
			}

			// Verify deletion with pagination
			console.log("[snapshot] Step 3: Verifying deletion");
			const remaining = await listAllObjects(BUCKET, `${META_PREFIX}${id}/`);
			if (remaining.length > 0) {
				console.error("[snapshot] DELETION INCOMPLETE - objects remain:", remaining);
				setResponseStatus(event, 500);
				return { success: false, error: "Deletion incomplete - some objects remain", remaining };
			}

			console.log("[snapshot] ===== DELETE SUCCESS for id:", id, "deleted", keysToDelete.length, "objects =====");
			return { success: true, message: `Snapshot ${id} deleted (${keysToDelete.length} objects)` };
		} catch (e: any) {
			console.error("[snapshot] ===== DELETE FAILED for id:", id, "=====");
			console.error("[snapshot] Error:", e.message, e.stack);
			setResponseStatus(event, 500);
			return { success: false, error: e.message || "Snapshot delete failed" };
		}
	}

	// POST /api/snapshots/:id/multipart/init — initiate multipart upload, return presigned part URLs
	if (method === "POST" && path.match(/^\/api\/snapshots\/[^/]+\/multipart\/init$/)) {
		try {
			const parts = path.split("/").filter(Boolean);
			const id = parts[2];
			if (!(await snapshotExists(id))) throw new Error("Snapshot not found");

			const body = await readBody(event);
			const totalParts = Number(body.totalParts);
			if (!totalParts || totalParts < 1) throw new Error("Invalid totalParts");

			// Initiate multipart upload
			const createResult = await s3.send(new CreateMultipartUploadCommand({
				Bucket: BUCKET,
				Key: `snapshots/${id}/${id}`,
			}));
			const UploadId = createResult.UploadId;
			if (!UploadId) throw new Error("Failed to initiate multipart upload");

			// Generate presigned PUT URLs for each part
			const partUrls: string[] = [];
			for (let i = 1; i <= totalParts; i++) {
				const uploadPartCommand = new UploadPartCommand({
					Bucket: BUCKET,
					Key: `snapshots/${id}/${id}`,
					UploadId: UploadId as string,
					PartNumber: i,
				});
				const partUrl = await getSignedUrl(s3, uploadPartCommand, { expiresIn: 3600 });
				partUrls.push(partUrl);
			}

			multipartUploads.set(id, { uploadId: UploadId, totalParts, completedParts: 0 });

			return { uploadId: UploadId, partUrls };
		} catch (e: any) {
			setResponseStatus(event, 500);
			return { error: e.message || "Snapshot multipart init failed" };
		}
	}

	// POST /api/snapshots/:id/multipart/complete — complete multipart upload
	if (method === "POST" && path.match(/^\/api\/snapshots\/[^/]+\/multipart\/complete$/)) {
		try {
			const parts = path.split("/").filter(Boolean);
			const id = parts[2];
			if (!(await snapshotExists(id))) throw new Error("Snapshot not found");

			const body = await readBody(event);
			const { uploadId, parts: completedParts } = body as { uploadId: string; parts: any[] };
			if (!uploadId || !completedParts) throw new Error("Missing uploadId or parts");

			const completeCommand = new CompleteMultipartUploadCommand({
				Bucket: BUCKET,
				Key: `snapshots/${id}/${id}`,
				UploadId: uploadId as string,
				MultipartUpload: {
					Parts: completedParts.map((p: any) => ({
						PartNumber: p.partNumber,
						ETag: p.etag,
					})),
				},
			});
			await s3.send(completeCommand);

			multipartUploads.delete(id);

			return { success: true, message: "Snapshot upload complete" };
		} catch (e: any) {
			setResponseStatus(event, 500);
			return { error: e.message || "Snapshot multipart complete failed" };
		}
	}

	// POST /api/snapshots/:id/multipart/abort — abort multipart upload
	if (method === "POST" && path.match(/^\/api\/snapshots\/[^/]+\/multipart\/abort$/)) {
		try {
			const parts = path.split("/").filter(Boolean);
			const id = parts[2];
			if (!(await snapshotExists(id))) throw new Error("Snapshot not found");

			const body = await readBody(event);
			const { uploadId } = body as { uploadId: string };
			if (!uploadId) throw new Error("Missing uploadId");

			try {
				const abortCommand = new AbortMultipartUploadCommand({
					Bucket: BUCKET,
					Key: `snapshots/${id}/${id}`,
					UploadId: uploadId as string,
				});
				await s3.send(abortCommand);
			} catch {} // ignore abort errors

			multipartUploads.delete(id);

			return { success: true };
		} catch (e: any) {
			setResponseStatus(event, 500);
			return { error: e.message || "Snapshot multipart abort failed" };
		}
	}

	// GET /api/snapshots/:id/url — get a presigned GET URL for downloading
	if (method === "GET" && path.startsWith("/api/snapshots/") && path.endsWith("/url")) {
		try {
			const parts = path.split("/").filter(Boolean);
			const id = parts[parts.length - 2];
			if (!id || !SNAPSHOT_ID_RE.test(id)) throw new Error("Invalid snapshot ID");

			if (!(await snapshotExists(id))) throw new Error("Snapshot not found");

			const getCommand = new GetObjectCommand({
				Bucket: BUCKET,
				Key: `snapshots/${id}/${id}`,
			});

			const getUrl = await getSignedUrl(s3, getCommand, { expiresIn: 3600 });
			return { url: getUrl };
		} catch (e: any) {
			setResponseStatus(event, 500);
			return { error: e.message || "Snapshot URL failed" };
		}
	}

	setResponseStatus(event, 404);
	return { error: "Not found" };
});

async function snapshotExists(id: string): Promise<boolean> {
	try {
		const meta = await readSnapshotMeta(id);
		return !!meta;
	} catch {
		return false;
	}
}
