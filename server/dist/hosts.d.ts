import { WebSocket } from "ws";
import type { HostMessage, HostOperation } from "@jauntsh/shared";
export declare class Host {
    readonly id: string;
    readonly owner: string;
    readonly socket: WebSocket;
    publicKey: string;
    region: string;
    private allocated;
    idleSince: number;
    lastSeen: number;
    private readonly pending;
    readonly streams: Map<string, WebSocket>;
    constructor(id: string, owner: string, socket: WebSocket);
    get occupied(): boolean;
    set occupied(occupied: boolean);
    call<T>(operation: HostOperation, ms?: number): Promise<T>;
    send(operation: HostOperation): void;
    get alive(): boolean;
    reply(message: Extract<HostMessage, {
        type: "reply";
    }>): void;
    close(): void;
}
export declare class Hosts {
    readonly items: Map<string, Host>;
    choose(owner: string, region?: string): Host;
    get(owner: string, id: string | null): Host;
}
export type HostCredential = {
    id: string;
    token: string;
    owner: string;
};
export interface HostProvider {
    enroll(body: {
        document: string;
        signature: string;
    }): Promise<HostCredential>;
    provision(owner: string, region?: string): Promise<string>;
    terminate(id: string): Promise<void>;
}
