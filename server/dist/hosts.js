import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { HttpError } from "./db.js";
export class Host {
    id;
    owner;
    socket;
    publicKey = "";
    region = "";
    allocated = false;
    idleSince = Date.now();
    lastSeen = Date.now();
    pending = new Map();
    streams = new Map();
    constructor(id, owner, socket) {
        this.id = id;
        this.owner = owner;
        this.socket = socket;
    }
    get occupied() { return this.allocated; }
    set occupied(occupied) {
        if (this.allocated && !occupied)
            this.idleSince = Date.now();
        this.allocated = occupied;
    }
    call(operation, ms = 100_000) {
        if (!this.alive)
            return Promise.reject(new Error("Host disconnected"));
        const requestId = randomUUID();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(requestId);
                reject(new Error("Host operation timed out"));
            }, ms);
            this.pending.set(requestId, { resolve: (result) => resolve(result), reject, timer });
            this.socket.send(JSON.stringify({ requestId, ...operation }), (error) => {
                if (error)
                    this.reply({ type: "reply", requestId, error: "Host disconnected" });
            });
        });
    }
    send(operation) {
        if (this.alive)
            this.socket.send(JSON.stringify(operation));
    }
    get alive() { return this.socket.readyState === WebSocket.OPEN && Date.now() - this.lastSeen < 25_000; }
    reply(message) {
        const pending = this.pending.get(message.requestId);
        if (!pending)
            return;
        this.pending.delete(message.requestId);
        clearTimeout(pending.timer);
        if (message.error)
            pending.reject(new Error(message.error));
        else
            pending.resolve(message.result);
    }
    close() {
        for (const [requestId] of this.pending)
            this.reply({ type: "reply", requestId, error: "Host disconnected" });
        for (const client of this.streams.values())
            client.close(1011, "Host disconnected");
        this.streams.clear();
    }
}
export class Hosts {
    items = new Map();
    choose(owner, region) {
        const host = [...this.items.values()].find((item) => item.owner === owner && item.alive && item.publicKey && !item.occupied && (!region || item.region === region));
        if (!host)
            throw new HttpError(503, "No available host in the selected region");
        return host;
    }
    get(owner, id) {
        const host = id ? this.items.get(id) : undefined;
        if (!host || host.owner !== owner || !host.alive)
            throw new HttpError(503, "Machine host is unavailable");
        return host;
    }
}
//# sourceMappingURL=hosts.js.map