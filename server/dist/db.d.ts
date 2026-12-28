import postgres from "postgres";
import type { CheckpointInfo, Lease, MachineStatus, StoredManifest } from "@jauntsh/shared";
import type { ChunkStore } from "./storage.js";
import type { Connection } from "./db-query.js";
export declare class HttpError extends Error {
    readonly statusCode: number;
    constructor(statusCode: number, message: string);
}
type MachineRow = {
    id: string;
    owner: string;
    name: string;
    encrypted: boolean;
    seq: number | null;
    lease_id: string | null;
    expires_at: Date | null;
    host_id: string | null;
    browser_guard: boolean;
    last_save: Date | null;
    size: number | null;
    deleted_at: Date | null;
};
type Publication = {
    label?: string;
    rollback?: {
        fromSeq: number;
        nextLeaseId: string;
    };
};
export type Coordinator = Pick<CoordinatorDatabase, "migrate" | "create" | "row" | "status" | "list" | "remove" | "lease" | "release" | "recoverBrowser" | "handoff" | "rollback" | "rememberUploads" | "publish" | "manifest" | "checkpoints" | "requireCheckpointObjects" | "createShare" | "sharedCheckpoint" | "revokeShare">;
export declare abstract class CoordinatorDatabase {
    private readonly connection;
    constructor(connection: Connection);
    abstract migrate(): Promise<void>;
    create(owner: string, name: string, encrypted: boolean): Promise<{
        id: string;
    }>;
    row(owner: string, id: string): Promise<MachineRow>;
    status(owner: string, id: string): Promise<MachineStatus>;
    list(owner: string): Promise<MachineStatus[]>;
    manifest(owner: string, id: string, seq: number | "latest"): Promise<StoredManifest>;
    requireCheckpointObjects(id: string, seq: number, hashes: string[]): Promise<void>;
    checkpoints(owner: string, id: string, label?: string): Promise<CheckpointInfo[]>;
    createShare(owner: string, id: string, seq: number | "latest", digest: string, expiresAt: string): Promise<{
        id: string;
        seq: number;
    }>;
    sharedCheckpoint(id: string, digest: string): Promise<{
        format: "jaunt/1";
        machineId: string;
        seq: number;
        parent: number | null;
        createdAt: string;
        unkernel: {
            version: string;
            fingerprint: string;
            cpus: number;
            memory64: boolean;
        };
        kernel: {
            bytes: number;
            chunkSize: 65536;
            chunks: [number, string][];
        };
        memory: {
            bytes: number;
            chunkSize: 65536;
            chunks: [number, string][];
        };
        disks: {
            device: string;
            identity: string;
            gen: number;
            uid: string;
            base: {
                kind: "bundled";
            } | {
                kind: "http";
                url: string;
                bytes: number;
                blake3: string;
                pages?: string[] | undefined;
            };
            overlay: {
                chunkSize: 65536;
                chunks: [number, string, number][];
            };
        }[];
        encryption: {
            alg: "AES-256-GCM";
            keyId: "k1";
        } | {
            alg: "none";
        };
        distro?: {
            kind: "http";
            url: string;
            bytes: number;
            blake3: string;
            pages?: string[] | undefined;
        } | undefined;
        packs?: [string, string, number, number][] | undefined;
        tag?: string | undefined;
    } | {
        format: "jaunt/2";
        machineId: string;
        seq: number;
        parent: number | null;
        unkernel: {
            version: string;
            fingerprint: string;
        };
        iv: string;
        ciphertext: string;
    }>;
    revokeShare(owner: string, machineId: string, id: string): Promise<void>;
    private lock;
    private requireLease;
    lease(owner: string, id: string, condition: {
        seq: number | null;
        browser?: boolean;
    } | {
        leaseId: string;
        recover?: boolean;
    }, agentHost?: string): Promise<Lease>;
    handoff(owner: string, id: string, sourceId: string, seq: number, hostId: string | null, browser?: boolean): Promise<Lease>;
    rollback(owner: string, id: string, targetId: string, sourceId: string, hostId: string | null, browser?: boolean): Promise<void>;
    release(owner: string, id: string, leaseId: string): Promise<void>;
    recoverBrowser(owner: string, id: string): Promise<void>;
    rememberUploads(owner: string, id: string, leaseId: string | undefined, hashes: string[]): Promise<void>;
    publish(owner: string, id: string, leaseId: string, manifest: StoredManifest, hashes: string[], store: ChunkStore, publication?: Publication): Promise<{
        leaseId: string;
        expiresAt: string;
    } | undefined>;
    private mirror;
    remove(owner: string, id: string): Promise<void>;
    collect(store: ChunkStore, retentionDays: number): Promise<void>;
    close(): Promise<void>;
}
export declare class Database extends CoordinatorDatabase {
    readonly sql: postgres.Sql<{}>;
    constructor(url: string, maxConnections?: number);
    migrate(): Promise<void>;
}
export {};
