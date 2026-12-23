import vscodeTextmate from "vscode-textmate";
import oniguruma from "vscode-oniguruma";
import { readFile } from "node:fs/promises";

const luaGrammar = JSON.parse(
    await readFile(
        new URL("./lua.tmLanguage.json", import.meta.url),
        "utf8"
    )
);

async function loadOniguruma() {
    let wasm;

    if (import.meta.url.startsWith("file:")) {

        const buffer = await readFile(
            new URL(
                "../node_modules/vscode-oniguruma/release/onig.wasm",
                import.meta.url
            )
        );

        wasm = buffer.buffer.slice(
            buffer.byteOffset,
            buffer.byteOffset + buffer.byteLength
        );
    } else {
        const response = await fetch(
            new URL("./onig.wasm", import.meta.url)
        );

        if (!response.ok) {
            throw new Error(
                `Failed to load Oniguruma WASM: ${response.status}`
            );
        }

        wasm = await response.arrayBuffer();
    }

    await oniguruma.loadWASM(wasm);

    return {
        createOnigScanner(patterns) {
            return new oniguruma.OnigScanner(patterns);
        },

        createOnigString(value) {
            return new oniguruma.OnigString(value);
        }
    };
}

const registry = new vscodeTextmate.Registry({
    onigLib: loadOniguruma(),

    loadGrammar(scopeName) {
        if (scopeName !== "source.lua") {
            return null;
        }

        return vscodeTextmate.parseRawGrammar(
            JSON.stringify(luaGrammar),
            "lua.tmLanguage.json"
        );
    }
});

const grammar = await registry.loadGrammar("source.lua");

if (!grammar) {
    throw new Error("Failed to load Lua TextMate grammar");
}

function escapeHtml(value) {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function highlight(source) {
    const parts = source.split(/(\r\n|\n|\r)/);

    let ruleStack = vscodeTextmate.INITIAL;
    let result = "";

    for (let i = 0; i < parts.length; i += 2) {
        const line = parts[i];

        const tokenized = grammar.tokenizeLine(
            line,
            ruleStack
        );

        ruleStack = tokenized.ruleStack;

        let position = 0;

        for (const token of tokenized.tokens) {
            if (token.startIndex > position) {
                result += escapeHtml(
                    line.slice(position, token.startIndex)
                );
            }

            const text = line.slice(
                token.startIndex,
                token.endIndex
            );

            const scopes = token.scopes;

            if (scopes.length > 1) {
                result += `<span class="${escapeHtml(scopes.map(scope => scope.replace(/\.lua$/, "").replace(/\./g, "-")).join(" "))}">${escapeHtml(text)}</span>`;
            } else {
                result += escapeHtml(text);
            }

            position = token.endIndex;
        }

        if (position < line.length) {
            result += escapeHtml(line.slice(position));
        }

        if (i + 1 < parts.length) {
            result += parts[i + 1];
        }
    }

    return result;
}