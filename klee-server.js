import { initialize as initializeLua } from "./src/lua-server.js";

export async function initialize(filepath, vfs) {
    let luaService = null;

    if (vfs !== null) {
        const source = new TextDecoder().decode(vfs.readFile(filepath));

        const wasmUri = typeof window === "object"
            ? new URL("./glue.wasm", import.meta.url).href
            : undefined;

        luaService = await initializeLua(source, vfs, wasmUri);
    }

    return {
        errorReport: [],

        initializationResult: {
            result: luaService?.initialOutput ?? "",
            errorReport: []
        },

        async do(line) {
            if (luaService === null) {
                throw new Error(
                    "The Lua language server was initialized without a VFS."
                );
            }

            return luaService.do(line);
        },

        highlight(source) {
            return source;
        }
    };
}