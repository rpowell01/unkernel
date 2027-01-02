// /api/snapshots/:id — delete a snapshot from S3
// Uses Nitro's file-based routing: server/api/snapshots/[id].delete.ts
// handles DELETE /api/snapshots/:id
import { defineEventHandler } from "h3";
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

export default defineEventHandler(async (event) => {
	const id = event.context.params?.id as string;
	console.log("[snapshot] ===== DELETE START for id:", id, "=====");
	if (!id) {
		event.res.status = 400;
		return { error: "Snapshot ID required" };
	}
	try {
		// List ALL objects under the snapshot prefix (handle pagination)
		const keysToDelete: string[] = [];
		let continuationToken: string | undefined;
		do {
			const listRes = await s3.send(new ListObjectsV2Command({
				Bucket: BUCKET,
				Prefix: `${META_PREFIX}${id}/`,
				ContinuationToken: continuationToken,
			}));
			console.log("[snapshot] Listing objects with prefix:", `${META_PREFIX}${id}/`);
			if (listRes.Contents) {
				for (const obj of listRes.Contents) {
					if (obj.Key) {
						keysToDelete.push(obj.Key);
						console.log("[snapshot] Found object:", obj.Key, "Size:", obj.Size);
					}
				}
			}
			continuationToken = listRes.NextContinuationToken;
		} while (continuationToken);

		console.log("[snapshot] Total objects to delete:", keysToDelete.length);

		if (keysToDelete.length === 0) {
			console.warn("[snapshot] WARNING: No objects found for id:", id);
			return { success: false, message: `No snapshot data found for ${id}` };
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

		// Verify deletion
		console.log("[snapshot] Step 3: Verifying deletion");
		const verifyRes = await s3.send(new ListObjectsV2Command({
			Bucket: BUCKET,
			Prefix: `${META_PREFIX}${id}/`,
		}));
		if (verifyRes.Contents && verifyRes.Contents.length > 0) {
			const remaining = verifyRes.Contents.map(o => o.Key);
			console.error("[snapshot] DELETION INCOMPLETE - objects remain:", remaining);
			event.res.status = 500;
			return { error: "Deletion incomplete - some objects remain", remaining };
		}

		console.log("[snapshot] ===== DELETE SUCCESS for id:", id, "deleted", keysToDelete.length, "objects =====");
		return { success: true, message: `Snapshot ${id} deleted (${keysToDelete.length} objects)` };
	} catch (e: any) {
		console.error("[snapshot] ===== DELETE FAILED for id:", id, "=====");
		console.error("[snapshot] Error:", e.message, e.stack);
		event.res.status = 500;
		return { error: e.message || "Snapshot delete failed" };
	}
});
