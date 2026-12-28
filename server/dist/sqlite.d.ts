import { CoordinatorDatabase } from "./db.js";
export declare class SqliteDatabase extends CoordinatorDatabase {
    private readonly sqlite;
    constructor(path: string);
    migrate(): Promise<void>;
}
