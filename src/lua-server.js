import { LuaFactory } from "wasmoon";

const MOUNT_POINT = "/klee";

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;

const ERRNO = {
    EPERM: 63,
    ENOENT: 44,
    EIO: 29,
    EEXIST: 20,
    ENOTDIR: 54,
    EISDIR: 31,
    EINVAL: 28,
    ENOTEMPTY: 55
};

function errnoFor(error) {
    if (Number.isInteger(error?.u)) {
        return error.u;
    }

    const message = String(error?.message ?? error).toLowerCase();

    if (message.includes("no such file") || message.includes("not found")) {
        return ERRNO.ENOENT;
    }
    if (message.includes("file exists") || message.includes("already exists")) {
        return ERRNO.EEXIST;
    }
    if (message.includes("not a directory")) {
        return ERRNO.ENOTDIR;
    }
    if (message.includes("is a directory") ||
        message.includes("not a regular file")) {
        return ERRNO.EISDIR;
    }
    if (message.includes("not empty")) {
        return ERRNO.ENOTEMPTY;
    }
    if (message.includes("invalid path")) {
        return ERRNO.EINVAL;
    }
    if (message.includes("cannot delete") ||
        message.includes("cannot rename")) {
        return ERRNO.EPERM;
    }

    return ERRNO.EIO;
}

function withErrno(FS, operation) {
    try {
        return operation();
    } catch (error) {
        if (error instanceof FS.g) {
            throw error;
        }

        throw new FS.g(errnoFor(error));
    }
}

function asDate(timestamp) {
    return new Date(Number(timestamp / 1_000_000n));
}

function mountVFS(FS, vfs) {
    function nodePath(node) {
        const parts = [];

        while (node.parent !== node) {
            parts.unshift(node.name);
            node = node.parent;
        }

        return vfs.normalize(parts.join("/") || ".");
    }

    function getStat(path) {
        return withErrno(FS, () => vfs.stat(path));
    }

    function modeFor(stat) {
        const type = stat.type === "directory" ? S_IFDIR : S_IFREG;
        return type | (stat.mode & 0o7777);
    }

    function makeNode(parent, name, mode) {
        const node = FS.createNode(parent, name, mode, 0);

        node.timestamp = Date.now();

        if ((mode & S_IFMT) === S_IFDIR) {
            node.m = Object.create(null);
            node.h = directoryNodeOps;
            node.l = directoryStreamOps;
        } else {
            node.m = null;
            node.o = 0;
            node.h = fileNodeOps;
            node.l = fileStreamOps;
        }

        if (parent) {
            parent.m[name] = node;
            parent.timestamp = node.timestamp;
        }

        return node;
    }

    function lookup(parent, name) {
        return withErrno(FS, () => {
            const path = vfs.normalize(`${nodePath(parent)}/${name}`);
            const stat = vfs.stat(path);
            const node = makeNode(parent, name, modeFor(stat));

            if (stat.type === "file") {
                node.o = stat.size;
            }

            return node;
        });
    }

    function resizeFile(path, size) {
        const current = vfs.readFile(path);
        const resized = new Uint8Array(size);

        resized.set(current.subarray(0, size));
        vfs.writeFile(path, resized);
    }

    function listDirectory(node) {
        const path = nodePath(node);

        return withErrno(FS, () => [
            ".",
            "..",
            ...vfs.getDirectoryNames(path).map(name => vfs.basename(name)),
            ...vfs.getFilenames(path).map(name => vfs.basename(name))
        ]);
    }

    const directoryNodeOps = {
        C(node) {
            const stat = getStat(nodePath(node));
            const size = stat.size;

            return {
                dev: 1,
                ino: node.id,
                mode: modeFor(stat),
                nlink: stat.nlink,
                uid: stat.uid,
                gid: stat.gid,
                rdev: 0,
                size,
                atime: asDate(stat.atime),
                mtime: asDate(stat.mtime),
                ctime: asDate(stat.ctime),
                Ba: 4096,
                blocks: Math.ceil(size / 4096)
            };
        },

        v(node, attributes) {
            const path = nodePath(node);

            withErrno(FS, () => {
                const entry = vfs.getEntry(path);

                if (attributes.size !== undefined) {
                    if (entry.type !== "file") {
                        throw new Error(`Is a directory: ${path}`);
                    }

                    resizeFile(path, attributes.size);
                    node.o = attributes.size;
                }

                if (attributes.mode !== undefined) {
                    entry.mode = attributes.mode & 0o7777;
                }

                if (attributes.timestamp !== undefined) {
                    const timestamp =
                        BigInt(Math.trunc(attributes.timestamp)) * 1_000_000n;

                    entry.atime = timestamp;
                    entry.mtime = timestamp;
                    entry.ctime = timestamp;
                }

                node.mode = modeFor(vfs.stat(path));
            });
        },

        lookup(parent, name) {
            return lookup(parent, name);
        },

        J(parent, name, mode) {
            const path = vfs.normalize(`${nodePath(parent)}/${name}`);

            withErrno(FS, () => {
                if ((mode & S_IFMT) === S_IFDIR) {
                    vfs.mkdir(path, mode & 0o7777);
                } else {
                    vfs.writeFile(path, new Uint8Array(), mode & 0o7777);
                }
            });

            return makeNode(parent, name, mode);
        },

        rename(node, newParent, newName) {
            const oldPath = nodePath(node);
            const newPath =
                vfs.normalize(`${nodePath(newParent)}/${newName}`);

            withErrno(FS, () => {
                if (vfs.exists(newPath)) {
                    const destination = vfs.stat(newPath);

                    if (destination.type === "file") {
                        vfs.deleteFile(newPath);
                    } else {
                        vfs.deleteDirectory(newPath);
                    }
                }

                vfs.rename(oldPath, newPath);
            });

            delete node.parent.m[node.name];

            node.name = newName;
            node.parent = newParent;

            newParent.m[newName] = node;
            newParent.timestamp = Date.now();
        },

        unlink(parent, name) {
            const path = vfs.normalize(`${nodePath(parent)}/${name}`);

            withErrno(FS, () => vfs.deleteFile(path));

            delete parent.m[name];
            parent.timestamp = Date.now();
        },

        rmdir(parent, name) {
            const path = vfs.normalize(`${nodePath(parent)}/${name}`);

            withErrno(FS, () => vfs.deleteDirectory(path));

            delete parent.m[name];
            parent.timestamp = Date.now();
        },

        readdir(node) {
            return listDirectory(node);
        }
    };

    const fileNodeOps = {
        C: directoryNodeOps.C,
        v: directoryNodeOps.v
    };

    const directoryStreamOps = {
        D(stream, offset, whence) {
            if (whence === 1) {
                offset += stream.position;
            }

            if (offset < 0) {
                throw new FS.g(ERRNO.EINVAL);
            }

            return offset;
        }
    };

    const fileStreamOps = {
        D(stream, offset, whence) {
            if (whence === 1) {
                offset += stream.position;
            } else if (whence === 2) {
                offset += getStat(nodePath(stream.node)).size;
            }

            if (offset < 0) {
                throw new FS.g(ERRNO.EINVAL);
            }

            return offset;
        },

        read(stream, buffer, offset, length, position) {
            const contents = withErrno(
                FS,
                () => vfs.readFile(nodePath(stream.node))
            );

            if (position >= contents.length) {
                return 0;
            }

            const count = Math.min(length, contents.length - position);

            buffer.set(
                contents.subarray(position, position + count),
                offset
            );

            return count;
        },

        write(stream, buffer, offset, length, position) {
            if (length === 0) {
                return 0;
            }

            const path = nodePath(stream.node);

            withErrno(FS, () => {
                const current = vfs.readFile(path);
                const end = position + length;
                const updated = new Uint8Array(
                    Math.max(current.length, end)
                );

                updated.set(current);
                updated.set(
                    buffer.subarray(offset, offset + length),
                    position
                );

                vfs.writeFile(path, updated);
            });

            stream.node.o = Math.max(
                stream.node.o,
                position + length
            );

            stream.node.timestamp = Date.now();

            return length;
        },

        T(stream, offset, length) {
            const path = nodePath(stream.node);
            const size = Math.max(
                getStat(path).size,
                offset + length
            );

            withErrno(FS, () => resizeFile(path, size));

            stream.node.o = size;
        }
    };

    const filesystem = {
        G: null,

        s() {
            return makeNode(null, "/", S_IFDIR | 0o777);
        },

        createNode(parent, name, mode) {
            return makeNode(parent, name, mode);
        },

        h: directoryNodeOps,
        l: directoryStreamOps
    };

    withErrno(FS, () => {
        try {
            FS.mkdir(MOUNT_POINT);
        } catch (error) {
            if (error?.u !== ERRNO.EEXIST) {
                throw error;
            }
        }

        FS.s(filesystem, {}, MOUNT_POINT);
        FS.chdir(MOUNT_POINT);
    });
}

function convertLuaQuotes(text) {
    return text.replace(
        /(^|[\s])'([^'\n]+)'(?=$|[\s.,:;!?)}\]])/gm,
        "$1`$2`"
    );
}

function parseLuaError(error) {
    let text = String(error?.message ?? error);

    if (!text || text === "Error") {
        text = error?.stack?.split("\n")[0] ?? text;
    }

    text = text.replace(/^Error:\s*/, "");

    const match = text.match(
        /^(?:@(.+)|\[string "([^"]*)"\]|([^:]+)):(\d+):\s*(.*)$/
    );

    if (!match) {
        return {
            errorCode: null,
            message: convertLuaQuotes(text),
            explanation: "",
            sourceFile: "",
            startLine: null,
            startPosition: null,
            endLine: null,
            endPosition: null
        };
    }

    return {
        errorCode: null,
        message: convertLuaQuotes(match[5]),
        explanation: "",
        sourceFile: (match[1] ?? match[2] ?? match[3]) === "stdin"
            ? null
            : (match[1] ?? match[2] ?? match[3]),
        startLine: Number(match[4]),
        startPosition: null,
        endLine: Number(match[4]),
        endPosition: null
    };
}

export async function initialize(initialCode, vfs, wasmUri, filepath) {
    if (!vfs) {
        throw new Error("The Lua server requires a VFS.");
    }

    const factory = new LuaFactory(wasmUri);
    const luaWasm = await factory.getLuaModule();

    mountVFS(luaWasm.module.FS, vfs);

    const lua = await factory.createEngine();
    const output = [];

    lua.global.set("print", (...args) => {
        output.push(args.map(String).join("\t"));
    });

    await lua.doString(`
        function __klee_execute(code, chunkName)
            local chunk, errorMessage = load(code, chunkName)

            if not chunk then
                error(errorMessage, 0)
            end

            return chunk()
        end
    `);

    const execute = lua.global.get("__klee_execute");

    let initializationResult;

    if (initialCode) {
        try {
            await execute(initialCode, `@${filepath}`);

            initializationResult = {
                result: output.join("\n"),
                errorReport: []
            };
        } catch (error) {
            initializationResult = {
                result: output.join("\n"),
                errorReport: [parseLuaError(error)]
            };
        }
    } else {
        initializationResult = {
            result: "",
            errorReport: []
        };
    }

    return {
        errorReport: initializationResult.errorReport,
        initializationResult,

        async do(line) {
            output.length = 0;

            try {
                await execute(line, "=stdin");

                return {
                    result: output.join("\n"),
                    errorReport: []
                };
            } catch (error) {
                return {
                    result: output.join("\n"),
                    errorReport: [parseLuaError(error)]
                };
            }
        }
    };
}