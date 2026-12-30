// /api/snapshots: snapshot metadata and presigned URLs for S3 storage.
// Snapshots are stored in an S3-compatible bucket (SeaweedFS) and managed
// with in-memory metadata (id, label, createdAt). In production, this should
// be backed by SQLite or PostgreSQL.
import { defineHandler } from "nitro";
import {
	S3Client,
	PutObjectCommand,
	GetObjectCommand,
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
	requestChecksumCalculation: "NEVER",
	responseChecksumValidation: "NEVER",
});

const BUCKET = process.env.SNAPSHOT_S3_BUCKET ?? "snapshots";

// In-memory snapshot metadata (lost on server restart).
const snapshots = new Map<string, { id: string; label: string; createdAt: string }>();

// In-memory multipart upload state (lost on server restart).
const multipartUploads = new Map<
	string,
	{ uploadId: string; totalParts: number; completedParts: number }
>();

async function readBody(event: any): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		const req = event.node?.req || event.req;
		if (!req) {
			reject(new Error("No request object available"));
			return;
		}
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString()));
			} catch (e) {
				reject(e);
			}
		});
		req.on("error", reject);
	});
}

export default defineHandler(async (event) => {
	const method = event.method;
	const path = event.path ?? "";

	// GET /api/snapshots — list all snapshots
	if (method === "GET" && path === "/api/snapshots") {
		return { snapshots: Array.from(snapshots.values()) };
	}

	// POST /api/snapshots — create a snapshot entry and return a presigned PUT URL
	if (method === "POST" && path === "/api/snapshots") {
		try {
			const id = crypto.randomUUID();
			const label = `snapshot-${Date.now()}`;

			const putCommand = new PutObjectCommand({
				Bucket: BUCKET,
				Key: `snapshots/${id}`,
			});

			const putUrl = await getSignedUrl(s3, putCommand, { expiresIn: 3600 });

			snapshots.set(id, { id, label, createdAt: new Date().toISOString() });

			return { id, url: putUrl };
		} catch (e: any) {
			return { error: e.message || "Snapshot create failed", status: 500 };
		}
	}

	// POST /api/snapshots/:id/multipart/init — initiate multipart upload, return presigned part URLs
	if (method === "POST" && path.match(/^\/api\/snapshots\/[^/]+\/multipart\/init$/)) {
		try {
			const parts = path.split("/").filter(Boolean);
			const id = parts[2];
			const snapshot = snapshots.get(id);
			if (!snapshot) throw new Error("Snapshot not found");

			const body = await readBody(event);
			const totalParts = Number(body.totalParts);
			if (!totalParts || totalParts < 1) throw new Error("Invalid totalParts");

			// Initiate multipart upload
			const createResult = await s3.send(new CreateMultipartUploadCommand({
				Bucket: BUCKET,
				Key: `snapshots/${id}`,
			}));
			const UploadId = createResult.UploadId;
			if (!UploadId) throw new Error("Failed to initiate multipart upload");

			// Generate presigned PUT URLs for each part
			const partUrls: string[] = [];
			for (let i = 1; i <= totalParts; i++) {
				const uploadPartCommand = new UploadPartCommand({
					Bucket: BUCKET,
					Key: `snapshots/${id}`,
					UploadId: UploadId as string,
					PartNumber: i,
				});
				const partUrl = await getSignedUrl(s3, uploadPartCommand, { expiresIn: 3600 });
				partUrls.push(partUrl);
			}

			multipartUploads.set(id, { uploadId: UploadId, totalParts, completedParts: 0 });

			return { uploadId: UploadId, partUrls };
		} catch (e: any) {
			return { error: e.message || "Snapshot multipart init failed", status: 500 };
		}
	}

	// POST /api/snapshots/:id/multipart/complete — complete multipart upload
	if (method === "POST" && path.match(/^\/api\/snapshots\/[^/]+\/multipart\/complete$/)) {
		try {
			const parts = path.split("/").filter(Boolean);
			const id = parts[2];
			const snapshot = snapshots.get(id);
			if (!snapshot) throw new Error("Snapshot not found");

			const body = await readBody(event);
			const { uploadId, parts: completedParts } = body as { uploadId: string; parts: any[] };
			if (!uploadId || !completedParts) throw new Error("Missing uploadId or parts");

			const completeCommand = new CompleteMultipartUploadCommand({
				Bucket: BUCKET,
				Key: `snapshots/${id}`,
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

			return { success: true };
		} catch (e: any) {
			return { error: e.message || "Snapshot multipart complete failed", status: 500 };
		}
	}

	// POST /api/snapshots/:id/multipart/abort — abort multipart upload
	if (method === "POST" && path.match(/^\/api\/snapshots\/[^/]+\/multipart\/abort$/)) {
		try {
			const parts = path.split("/").filter(Boolean);
			const id = parts[2];
			const snapshot = snapshots.get(id);
			if (!snapshot) throw new Error("Snapshot not found");

			const body = await readBody(event);
			const { uploadId } = body as { uploadId: string };
			if (!uploadId) throw new Error("Missing uploadId");

			try {
				const abortCommand = new AbortMultipartUploadCommand({
					Bucket: BUCKET,
					Key: `snapshots/${id}`,
					UploadId: uploadId as string,
				});
				await s3.send(abortCommand);
			} catch {} // ignore abort errors

			multipartUploads.delete(id);

			return { success: true };
		} catch (e: any) {
			return { error: e.message || "Snapshot multipart abort failed", status: 500 };
		}
	}

	// GET /api/snapshots/:id/url — get a presigned GET URL for downloading
	if (method === "GET" && path.startsWith("/api/snapshots/") && path.endsWith("/url")) {
		try {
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
		} catch (e: any) {
			return { error: e.message || "Snapshot URL failed", status: 500 };
		}
	}

	throw new Error("Not found");
});
