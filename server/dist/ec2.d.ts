import type { HostProvider } from "./hosts.js";
type Region = {
    launchTemplate: string;
    identityCertificate: string;
};
export declare function ec2Hosts(accountId: string, regions: Record<string, Region>): HostProvider;
export {};
