// /api/snapshots: snapshot metadata and presigned URLs for S3 storage.
// Snapshots are stored in an S3-compatible bucket (SeaweedFS) and managed
// with in-memory metadata (id, label, createdAt). In production, this should
// be backed by SQLite or PostgreSQL.
import { defineHandler } from "nitro";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const s3 = new S3Client({
	endpoint: process.env.SNAPSHOT_S3_ENDPOINT,
	region: process.env.SNAPSHOT_S3_REGION ?? "us-east-1",
	credentials: {
		accessKeyId: process.env.SNAPSHOT_S3_ACCESS_KEY ?? "",
		secretAccessKey: process.env.SNAPSHOT_S3_SECRET_KEY ?? "",
	},
	forcePathStyle: true,
	requestChecksumCalculation: "NEVER",
	responseChecksumValidation: "NEVER",
});

const BUCKET = process.env.SNAPSHOT_S3_BUCKET ?? "snapshots";

// In-memory snapshot metadata (lost on server restart).
const snapshots = new Map<string, { id: string; label: string; createdAt: string }>();

export default defineHandler(async (event) => {
	const method = event.method;
	const path = event.path ?? "";

	// GET /api/snapshots — list all snapshots
	if (method === "GET" && path === "/api/snapshots") {
		return { snapshots: Array.from(snapshots.values()) };
	}

	// POST /api/snapshots — create a snapshot entry and return a presigned PUT URL
	if (method === "POST" && path === "/api/snapshots") {
		const id = crypto.randomUUID();
		const label = `snapshot-${Date.now()}`;

		const putCommand = new PutObjectCommand({
			Bucket: BUCKET,
			Key: `snapshots/${id}`,
		});

		const putUrl = await getSignedUrl(s3, putCommand, { expiresIn: 3600 });

		snapshots.set(id, { id, label, createdAt: new Date().toISOString() });

		return { id, url: putUrl };
	}

	// GET /api/snapshots/:id/url — get a presigned GET URL for downloading
	if (method === "GET" && path.startsWith("/api/snapshots/") && path.endsWith("/url")) {
		const parts = path.split("/").filter(Boolean);
		const id = parts[parts.length - 2];
		if (!id) throw new Error("Invalid snapshot ID");
		const snapshot = snapshots.get(id);
		if (!snapshot) {
			throw new Error("Snapshot not found");
		}

		const getCommand = new GetObjectCommand({
			Bucket: BUCKET,
			Key: `snapshots/${id}`,
		});

		const getUrl = await getSignedUrl(s3, getCommand, { expiresIn: 3600 });

		return { url: getUrl };
	}

	throw new Error("Not found");
});
