import vscodeTextmate from "vscode-textmate";
import oniguruma from "vscode-oniguruma";
import luaGrammar from "./lua.tmLanguage.json" assert { type: "json" };

async function loadOniguruma() {
    const response = await fetch(
        new URL("./onig.wasm", import.meta.url)
    );

    if (!response.ok) {
        throw new Error(`Failed to load Oniguruma WASM: ${response.status}`);
    }

    await oniguruma.loadWASM(await response.arrayBuffer());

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
    const bracketStack = [];
    const bracketPairs = {
        ")": "(",
        "]": "[",
        "}": "{"
    };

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

            const scope = token.scopes.at(-1)
                .replace(/\.lua$/, "")
                .replace(/\./g, "-");

            const className = classForScope(token.scopes.at(-1));

            const isStringOrComment = token.scopes.some(
                scope => /^(string|comment)(\.|$)/.test(scope)
            );

            let runClass = null;
            let runText = "";

            function flushRun() {
                if (!runText) return;

                if (runClass) {
                    result += `<span class="${escapeHtml(runClass)}">${escapeHtml(runText)}</span>`;
                } else {
                    result += escapeHtml(runText);
                }

                runText = "";
            }

            for (const character of text) {
                let characterClass = scope === "source"
                    ? null
                    : className;

                if (!isStringOrComment) {
                    if ("([{".includes(character)) {
                        const depth = bracketStack.length;
                        characterClass = `bracket-${depth % 3}`;

                        bracketStack.push({
                            character,
                            color: characterClass
                        });
                    } else if (bracketPairs[character]) {
                        const expected = bracketPairs[character];
                        const top = bracketStack.at(-1);

                        if (top && top.character === expected) {
                            characterClass = top.color;
                            bracketStack.pop();
                        } else {
                            characterClass = `bracket-${bracketStack.length % 3}`;
                        }
                    }
                }

                if (characterClass !== runClass) {
                    flushRun();
                    runClass = characterClass;
                }

                runText += character;
            }

            flushRun();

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

function classForScope(scope) {
    scope = scope.replace(/\.lua$/, "");

    if (scope.startsWith("constant.numeric")) {
        return "constant-numeric";
    }

    if (scope.startsWith("string.")) {
        return "string";
    }

    if (scope.startsWith("punctuation.")) {
        return "punctuation";
    }

    return scope.replace(/\./g, "-");
}