import { openVellum, type Vellum, type VellumDriverConfig } from "@dandi007/vellum";
import { WIKI_MAX_BODY_BYTES, WIKI_NAMESPACE, WIKI_OP_NAMESPACE, WIKI_UI_NAMESPACE } from "./service.js";

function argVal(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

export function resolveStorageConfig(args: string[] = []): VellumDriverConfig {
  const storageKind = (argVal(args, "--storage") ?? process.env["WIKI_STORAGE"] ?? "sqlite").toLowerCase();
  if (storageKind === "postgres" || storageKind === "postgresql" || storageKind === "pg") {
    const connectionString = argVal(args, "--pg-url") ?? process.env["WIKI_PG_URL"] ?? process.env["DATABASE_URL"];
    if (!connectionString) {
      throw new Error("WIKI_PG_URL (or DATABASE_URL / --pg-url) is required when WIKI_STORAGE=postgres");
    }
    const schema = argVal(args, "--pg-schema") ?? process.env["WIKI_PG_SCHEMA"] ?? "public";
    return { driver: "postgres", connectionString, schema };
  }
  const path = argVal(args, "--db") ?? process.env["WIKI_DB"] ?? "/data/wiki.db";
  return { driver: "sqlite", path };
}

export async function openWikiVellum(storage: VellumDriverConfig): Promise<Vellum> {
  return openVellum({
    storage,
    namespaces: {
      [WIKI_NAMESPACE]: {
        uniqueTitle: true,
        defaultFilename: "content.md",
        maxBodyBytes: WIKI_MAX_BODY_BYTES,
      },
      [WIKI_UI_NAMESPACE]: {
        uniqueTitle: false,
        defaultFilename: "state.json",
        maxBodyBytes: 64 * 1024,
      },
      [WIKI_OP_NAMESPACE]: {
        uniqueTitle: false,
        defaultFilename: "receipt.json",
        maxBodyBytes: 16 * 1024,
      },
    },
  });
}
