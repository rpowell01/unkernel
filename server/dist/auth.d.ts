type ScopedToken = {
    owner: string;
    machine: string;
    host?: string;
    exp: number;
    save?: boolean;
};
type Principal = {
    owner: string;
    machine?: string;
    host?: string;
    browser?: boolean;
    save?: boolean;
};
export declare const hashToken: (token: string) => NonSharedBuffer;
export declare const bearer: (header?: string) => string;
export declare function createAuth(tokens: Record<string, string>): {
    principal: (header: string | undefined, machine?: string) => Principal;
    tokenFor: (data: ScopedToken, kind?: "host" | "browser") => string;
    ownerOnly: (header?: string) => string;
};
export {};
