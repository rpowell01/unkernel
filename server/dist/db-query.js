export const forUpdate = Symbol("row lock");
export function query(dialect, execute) {
    const postgres = dialect === "postgres";
    return (sql, ...args) => {
        const values = [];
        function bind(value) {
            values.push(value);
            return postgres ? "$" + values.length : "?";
        }
        let text = sql[0];
        for (const [index, arg] of args.entries()) {
            if (arg === forUpdate) {
                if (postgres)
                    text += " FOR UPDATE";
            }
            else if (Array.isArray(arg)) {
                const parameter = bind(JSON.stringify(arg));
                text += postgres ? "jsonb_array_elements_text(" + parameter + "::text::jsonb) AS hashes(value)" : "json_each(" + parameter + ")";
            }
            else if (arg !== null && typeof arg === "object") {
                const parameter = bind(JSON.stringify(arg.manifest));
                text += postgres ? parameter + "::text::jsonb" : parameter;
            }
            else {
                text += bind(arg);
            }
            text += sql[index + 1];
        }
        return execute(text, values);
    };
}
//# sourceMappingURL=db-query.js.map