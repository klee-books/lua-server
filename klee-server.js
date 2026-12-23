import { initialize as initializeLua } from "./src/lua-server.js";
import { highlight } from "./src/lua-highlighter.js";

export async function initialize(filepath, vfs) {
    if (vfs === undefined) {
        throw new Error("The Lua language server requires a VFS or null.");
    }

    let luaService = null;

    if (vfs !== null) {
        const source = new TextDecoder().decode(vfs.readFile(filepath));

        const wasmUri = typeof window === "object"
            ? new URL("./glue.wasm", import.meta.url).href
            : undefined;

        luaService = await initializeLua(source, vfs, wasmUri, filepath);
    }

    return {
        errorReport: [],

        initializationResult: luaService?.initializationResult ?? {
            result: "",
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

        async say(line) {
            if (luaService === null) {
                throw new Error(
                    "The Lua language server was initialized without a VFS."
                );
            }

            return luaService.do(line);
        },

        highlight(source) {
            return highlight(source);
        }
    };
}