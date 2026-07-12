export * as FileSystem from "./filesystem"

import { makeLocationNode } from "./effect/app-node"
import path from "path"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { FSUtil } from "./fs-util"
import { Location } from "./location"
import { PositiveInt, RelativePath } from "./schema"
import { FileSystemSearch } from "./filesystem/search"
import { Entry, FileSystem, FindInput, Match } from "@opencode-ai/schema/filesystem"
export { Entry, Match, Submatch } from "@opencode-ai/schema/filesystem"

export const ReadInput = Schema.Struct({
  path: RelativePath,
})
export type ReadInput = typeof ReadInput.Type

export const Content = Schema.Struct({
  uri: Schema.String,
  name: Schema.String.pipe(Schema.optional),
  content: Schema.String,
  encoding: Schema.Literals(["utf8", "base64"]),
  mime: Schema.String,
}).annotate({ identifier: "FileSystem.Content" })
export type Content = typeof Content.Type

export const ListInput = Schema.Struct({
  path: RelativePath.pipe(Schema.optional),
})
export type ListInput = typeof ListInput.Type

export const WriteInput = Schema.Struct({
  path: RelativePath,
  content: Schema.String,
})
export type WriteInput = typeof WriteInput.Type

export { FindInput }

export class GlobInput extends Schema.Class<GlobInput>("FileSystem.GlobInput")({
  pattern: Schema.String,
  path: RelativePath.pipe(Schema.optional),
  limit: PositiveInt.pipe(Schema.optional),
}) {}

export class GrepInput extends Schema.Class<GrepInput>("FileSystem.GrepInput")({
  pattern: Schema.String,
  path: RelativePath.pipe(Schema.optional),
  include: Schema.String.pipe(Schema.optional),
  limit: PositiveInt.pipe(Schema.optional),
}) {}

export const Event = FileSystem.Event

export interface Interface {
  readonly read: (input: ReadInput) => Effect.Effect<{ readonly content: Uint8Array; readonly mime: string }>
  readonly write: (input: WriteInput) => Effect.Effect<Entry>
  readonly list: (input?: ListInput) => Effect.Effect<Entry[]>
  readonly find: (input: FindInput) => Effect.Effect<Entry[]>
  readonly glob: (input: GlobInput) => Effect.Effect<readonly Entry[]>
  readonly grep: (input: GrepInput) => Effect.Effect<readonly Match[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/FileSystem") {}

const baseLayer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const location = yield* Location.Service
    const search = yield* FileSystemSearch.Service
    const root = yield* fs.realPath(location.directory).pipe(Effect.orDie)
    const resolve = Effect.fnUntraced(function* (input?: RelativePath) {
      const absolute = path.resolve(location.directory, input ?? ".")
      if (!FSUtil.contains(location.directory, absolute))
        return yield* Effect.die(new Error("Path escapes the location"))
      const real = yield* fs.realPath(absolute).pipe(Effect.orDie)
      if (!FSUtil.contains(root, real)) return yield* Effect.die(new Error("Path escapes the location"))
      return { absolute, real, directory: location.directory, root }
    })
    return Service.of({
      find: search.find,
      glob: search.glob,
      grep: search.grep,
      read: Effect.fn("FileSystem.read")(function* (input) {
        const target = yield* resolve(input.path)
        const info = yield* fs.stat(target.real).pipe(Effect.orDie)
        if (info.type !== "File") return yield* Effect.die(new Error("Path is not a file"))
        return {
          content: yield* fs.readFile(target.real).pipe(Effect.orDie),
          mime: FSUtil.mimeType(target.real),
        }
      }),
      write: Effect.fn("FileSystem.write")(function* (input) {
        const absolute = path.resolve(location.directory, input.path)
        if (!FSUtil.contains(location.directory, absolute))
          return yield* Effect.die(new Error("Path escapes the location"))
        // realPath fails for paths that don't exist yet, and a lexical fallback would
        // leave parent symlinks unresolved (a write through `dir -> /outside` would
        // escape). Canonicalize the deepest existing ancestor instead, then re-join
        // the missing suffix, which by construction contains no resolvable links.
        const realpath = (target: string) =>
          fs.realPath(target).pipe(
            Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)),
            Effect.orDie,
          )
        const missing = [path.basename(absolute)]
        let probe = path.dirname(absolute)
        let parentReal = yield* realpath(probe)
        while (parentReal === undefined) {
          if (probe === path.dirname(probe)) return yield* Effect.die(new Error("Path escapes the location"))
          missing.unshift(path.basename(probe))
          probe = path.dirname(probe)
          parentReal = yield* realpath(probe)
        }
        if (!FSUtil.contains(root, parentReal)) return yield* Effect.die(new Error("Path escapes the location"))
        const real = path.join(parentReal, ...missing)
        // Dangling symlinks stat as missing but writeFile would still follow them,
        // so the next path component must not be a link unless it resolves in-root.
        const entries = yield* fs.readDirectoryEntries(parentReal).pipe(Effect.orElseSucceed(() => []))
        const next = entries.find((entry) => entry.name === missing[0])
        if (next?.type === "symlink") {
          if (missing.length > 1) return yield* Effect.die(new Error("Path escapes the location"))
          const resolved = yield* realpath(real)
          if (!resolved || !FSUtil.contains(root, resolved))
            return yield* Effect.die(new Error("Path escapes the location"))
        }
        const existing = yield* fs.stat(real).pipe(Effect.option)
        if (Option.isSome(existing) && existing.value.type !== "File")
          return yield* Effect.die(new Error("Path is not a file"))
        yield* fs.writeWithDirs(real, input.content).pipe(Effect.orDie)
        const stat = yield* fs.stat(real).pipe(Effect.option)
        return Entry.make({
          path: input.path,
          type: "file",
          mtime: stat.pipe(
            Option.flatMap((value) => value.mtime),
            Option.map((date) => date.getTime()),
            Option.getOrUndefined,
          ),
        })
      }),
      list: Effect.fn("FileSystem.list")(function* (input = {}) {
        const target = yield* resolve(input.path)
        const info = yield* fs.stat(target.real).pipe(Effect.orDie)
        if (info.type !== "Directory") return yield* Effect.die(new Error("Path is not a directory"))
        const items = yield* fs.readDirectoryEntries(target.real).pipe(Effect.orDie)
        const entries = yield* Effect.forEach(
          items.filter(
            (item): item is (typeof items)[number] & { type: "file" | "directory" } =>
              item.type === "file" || item.type === "directory",
          ),
          (item) =>
            Effect.gen(function* () {
              const absolute = path.join(target.absolute, item.name)
              const relative = path.relative(target.directory, absolute)
              // mtime is best-effort so a listing survives entries deleted mid-stat
              const stat = yield* fs.stat(path.join(target.real, item.name)).pipe(Effect.option)
              return Entry.make({
                path: RelativePath.make(relative + (item.type === "directory" ? path.sep : "")),
                type: item.type,
                mtime: stat.pipe(
                  Option.flatMap((value) => value.mtime),
                  Option.map((date) => date.getTime()),
                  Option.getOrUndefined,
                ),
              })
            }),
          { concurrency: 16 },
        )
        return entries.sort((a, b) =>
          a.type === b.type ? a.path.localeCompare(b.path) : a.type === "directory" ? -1 : 1,
        )
      }),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer: baseLayer,
  deps: [FSUtil.node, Location.node, FileSystemSearch.node],
})
