import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { HttpError } from "./db.js";
export const hashToken = (token) => createHash("sha256").update(token).digest();
export const bearer = (header) => header?.startsWith("Bearer ") ? header.slice(7) : "";
export function createAuth(tokens) {
    const owners = Object.entries(tokens).map(([owner, token]) => ({ owner, digest: hashToken(token) }));
    const signingKey = randomBytes(32);
    const sign = (value) => createHmac("sha256", signingKey).update(value).digest();
    function tokenFor(data, kind = "host") {
        const body = Buffer.from(JSON.stringify(data)).toString("base64url");
        const prefix = `${kind}.${body}`;
        return `${prefix}.${sign(prefix).toString("base64url")}`;
    }
    function principal(header, machine) {
        const token = bearer(header);
        if (!token || token.length >= 4096)
            throw unauthorized();
        const digest = hashToken(token);
        const owner = owners.find((entry) => timingSafeEqual(digest, entry.digest));
        if (owner)
            return { owner: owner.owner };
        if (!machine)
            throw unauthorized();
        const [kind, body, mac, extra] = token.split(".");
        if ((kind !== "host" && kind !== "browser") || extra !== undefined || !body || !mac)
            throw unauthorized();
        const signature = Buffer.from(mac, "base64url");
        if (signature.length !== 32 || !timingSafeEqual(signature, sign(`${kind}.${body}`)))
            throw unauthorized();
        const record = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
        if (record.exp > Date.now() && record.machine === machine)
            return { ...record, browser: kind === "browser", save: record.save === true };
        throw unauthorized();
    }
    return { principal, tokenFor, ownerOnly: (header) => principal(header).owner };
}
function unauthorized() {
    return new HttpError(401, "Valid API token required");
}
//# sourceMappingURL=auth.js.map