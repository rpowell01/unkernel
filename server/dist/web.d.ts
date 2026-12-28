import type { FastifyInstance } from "fastify";
export type ResumePageOptions = {
    directory: string;
    objectOrigins?: string[];
};
export declare function resumePage(app: FastifyInstance, options: ResumePageOptions): Promise<void>;
