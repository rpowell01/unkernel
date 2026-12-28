import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
export const chunkKey = (machine, hash) => "machines/" + machine + (hash.startsWith("p_") ? "/packs/" : "/chunks/") + hash;
const manifestKey = (machine, seq) => "manifests/" + machine + "/" + seq + ".json";
export function s3Store(options) {
    const Bucket = options.bucket;
    const s3 = new S3Client({
        region: options.region, endpoint: options.endpoint,
        forcePathStyle: Boolean(options.endpoint),
        requestChecksumCalculation: "WHEN_REQUIRED",
        credentials: options.accessKeyId && options.secretAccessKey
            ? { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey }
            : undefined,
    });
    return {
        async exists(machine, hash) {
            try {
                await s3.send(new HeadObjectCommand({ Bucket, Key: chunkKey(machine, hash) }));
                return true;
            }
            catch (error) {
                if (error.$metadata?.httpStatusCode === 404)
                    return false;
                throw error;
            }
        },
        signGet: (machine, hash) => getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: chunkKey(machine, hash) }), { expiresIn: 300 }),
        signPut: (machine, hash) => getSignedUrl(s3, new PutObjectCommand({
            Bucket, Key: chunkKey(machine, hash), IfNoneMatch: "*",
        }), { expiresIn: 300, signableHeaders: new Set(["if-none-match"]) }),
        async putManifest(machine, manifest) {
            try {
                await s3.send(new PutObjectCommand({
                    Bucket, Key: manifestKey(machine, manifest.seq), Body: JSON.stringify(manifest),
                    ContentType: "application/json", IfNoneMatch: "*",
                }));
            }
            catch (error) {
                if (error.$metadata?.httpStatusCode !== 412)
                    throw error;
            }
        },
        async deleteManifest(machine, seq) { await s3.send(new DeleteObjectCommand({ Bucket, Key: manifestKey(machine, seq) })); },
        async deleteChunk(machine, hash) { await s3.send(new DeleteObjectCommand({ Bucket, Key: chunkKey(machine, hash) })); },
    };
}
//# sourceMappingURL=storage.js.map