// /api/snapshots — list and create snapshots
// Nitro file-based routing: server/snapshots/index.ts handles /api/snapshots
import { defineHandler } from "nitro";
import {
	S3Client,
	PutObjectCommand,
	GetObjectCommand,
	ListObjectsV2Command,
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
const META_PREFIX = "snapshots/";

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

export default defineHandler(async (event) => {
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
			event.res.status = 500;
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
			event.res.status = 500;
			return { error: e.message || "Snapshot create failed" };
		}
	}

	event.res.status = 404;
	return { error: "Not found" };
});
