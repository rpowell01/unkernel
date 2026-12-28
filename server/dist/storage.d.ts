import type { StoredManifest } from "@jauntsh/shared";
export interface ChunkStore {
    exists(machine: string, hash: string): Promise<boolean>;
    signGet(machine: string, hash: string): Promise<string>;
    signPut(machine: string, hash: string): Promise<string>;
    putManifest(machine: string, manifest: StoredManifest): Promise<void>;
    deleteManifest(machine: string, seq: number): Promise<void>;
    deleteChunk(machine: string, hash: string): Promise<void>;
}
export declare const chunkKey: (machine: string, hash: string) => string;
export declare function s3Store(options: {
    bucket: string;
    endpoint?: string;
    region: string;
    accessKeyId?: string;
    secretAccessKey?: string;
}): ChunkStore;
