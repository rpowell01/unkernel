import type { StoredManifest } from "@jauntsh/shared";
export type Value = string | number | boolean | null;
export declare const forUpdate: unique symbol;
type Argument = Value | typeof forUpdate | string[] | {
    manifest: StoredManifest;
};
export type Query = <Row = Record<string, unknown>>(sql: TemplateStringsArray, ...args: Argument[]) => Promise<Row[]>;
export declare function query(dialect: "postgres" | "sqlite", execute: <Row>(text: string, values: Value[]) => Promise<Row[]>): Query;
export interface Connection {
    query: Query;
    transaction<T>(job: (sql: Query) => Promise<T>): Promise<T>;
    close(): Promise<void>;
}
export {};
