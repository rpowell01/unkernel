import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { idSchema, shareIdSchema } from "@jauntsh/shared";
const PERMISSIONS_POLICY = [
    "camera", "microphone", "usb", "serial", "bluetooth", "hid", "geolocation", "display-capture", "midi", "payment",
].map((feature) => feature + "=()").join(", ");
export async function resumePage(app, options) {
    const origins = options.objectOrigins?.map((value) => {
        const url = new URL(value);
        if (!["http:", "https:"].includes(url.protocol) || url.origin !== value)
            throw new Error("Invalid browser object origin: " + value);
        return url.origin;
    }) ?? ["https:"];
    const csp = [
        "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
        "worker-src 'self' blob:", "img-src 'self' data:", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
        ["connect-src 'self'", ...origins].join(" "),
    ].join("; ");
    const headers = (reply) => reply.headers({
        "cache-control": "no-store", "content-security-policy": csp, "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff", "x-robots-tag": "noindex", "permissions-policy": PERMISSIONS_POLICY,
        "cross-origin-opener-policy": "same-origin",
    });
    const html = await readFile(resolve(options.directory, "index.html"));
    for (const [prefix, schema] of [["m", idSchema], ["s", shareIdSchema]]) {
        app.get(`/${prefix}/:id`, ({ params }, reply) => {
            schema.parse(params.id);
            return headers(reply).type("text/html; charset=utf-8").send(html);
        });
    }
    for (const [name, type] of [
        ["app.js", "text/javascript"], ["app.css", "text/css"], ["unkernel.wasm", "application/wasm"], ["zstd.wasm", "application/wasm"],
    ]) {
        const asset = await readFile(resolve(options.directory, name));
        app.get("/assets/jaunt/" + name, (_request, reply) => headers(reply).type(type).send(asset));
    }
}
//# sourceMappingURL=web.js.map