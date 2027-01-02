// /api/snapshots/:id — delete a snapshot from S3
// Nitro file-based routing: server/snapshots/[id].ts handles /api/snapshots/:id
import { defineEventHandler, setResponseStatus } from "h3";
import {
	S3Client,
	ListObjectsV2Command,
	DeleteObjectsCommand,
} from "@aws-sdk/client-s3";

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
	const id = event.context.params?.id as string;
	console.log("[snapshot] ===== DELETE START for id:", id, "=====");

	// Validate snapshot ID format — reject path traversal and special characters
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
});
