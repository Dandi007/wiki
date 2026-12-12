import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { VellumError, type ActorContext } from "@dandi007/vellum";
import type { WikiService } from "./service.js";

const READ_TOOLS: Tool[] = [
  {
    name: "wiki_list",
    description: "List Wiki pages (metadata only, ordered by updated_at desc) with optional status/tag/type/source filters.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["active", "archived"] },
        tag: { type: "string" },
        type: { type: "string" },
        source: { type: "string" },
        limit: { type: "integer" },
        cursor: { type: "string" },
      },
    },
  },
  {
    name: "wiki_search",
    description: "Full-text search across Wiki pages (FTS + jieba CJK tokenization), returning 1-based line numbers and snippets.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string" },
        include_archived: { type: "boolean" },
        tag: { type: "string" },
        type: { type: "string" },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "wiki_get",
    description: "Read a Wiki page by id or title with optional start_line/end_line range or historical at_revision snapshot.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        start_line: { type: "integer" },
        end_line: { type: "integer" },
        at_revision: { type: "integer" },
      },
    },
  },
  {
    name: "wiki_versions",
    description: "List historical revision snapshots of a Wiki page.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string" },
      },
    },
  },
];

const WRITE_TOOLS: Tool[] = [
  {
    name: "wiki_create",
    description: "Create a new Wiki page (pure Markdown without frontmatter; unique title per tenant; optional request_id for idempotency).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "body"],
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        summary: { type: "string" },
        type: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        sources: { type: "array", items: { type: "string" } },
        collections: { type: "array", items: { type: "string" } },
        request_id: { type: "string" },
      },
    },
  },
  {
    name: "wiki_update",
    description: "Update Wiki page metadata, partial edits, or full body with optimistic CAS (expected_revision).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string" },
        expected_revision: { type: "integer" },
        expected_meta_revision: { type: "integer" },
        expected_body_revision: { type: "integer" },
        title: { type: "string" },
        body: { type: "string" },
        edits: {
          type: "array",
          items: {
            type: "object",
            required: ["old", "new"],
            properties: { old: { type: "string" }, new: { type: "string" } },
          },
        },
        summary: { type: ["string", "null"] },
        type: { type: ["string", "null"] },
        tags: { type: "array", items: { type: "string" } },
        sources: { type: ["array", "null"], items: { type: "string" } },
        collections: { type: ["array", "null"], items: { type: "string" } },
        status: { type: "string", enum: ["active", "archived"] },
        maintenance: { type: "boolean" },
      },
    },
  },
  {
    name: "wiki_delete",
    description: "Soft-delete a Wiki page with CAS (expected_revision = metaRevision; snapshots remain readable via at_revision).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "expected_revision"],
      properties: {
        id: { type: "string" },
        expected_revision: { type: "integer" },
      },
    },
  },
];

const WRITE_TOOL_NAMES = new Set(WRITE_TOOLS.map((t) => t.name));

function okJson(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }], isError: false };
}

function errJson(err: unknown) {
  if (err instanceof VellumError) {
    return { content: [{ type: "text" as const, text: JSON.stringify(err.toPayload()) }], isError: true };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text" as const, text: JSON.stringify({ code: "INTERNAL_ERROR", message }) }], isError: true };
}

export function createWikiMcpServer(service: WikiService, actor: ActorContext): Server {
  const server = new Server(
    { name: "vellum-wiki", version: "0.1.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "Wiki is a pure-Markdown knowledge base powered by Vellum. Read with wiki_search/wiki_get; write clean Markdown without YAML frontmatter using wiki_create/wiki_update with expected_revision CAS.",
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: actor.scope === "write" ? [...READ_TOOLS, ...WRITE_TOOLS] : READ_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: rawArgs } = req.params;
    const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;

    if (WRITE_TOOL_NAMES.has(name) && actor.scope !== "write") {
      return errJson(new VellumError("FORBIDDEN", "Read-only token cannot invoke write tools"));
    }

    try {
      switch (name) {
        case "wiki_list":
          return okJson(
            await service.listPages(actor, {
              status: args["status"] as "active" | "archived" | undefined,
              tag: args["tag"] as string | undefined,
              type: args["type"] as string | undefined,
              source: args["source"] as string | undefined,
              limit: args["limit"] as number | undefined,
              cursor: args["cursor"] as string | undefined,
            }),
          );
        case "wiki_search":
          return okJson(
            await service.searchPages(actor, {
              query: String(args["query"] ?? ""),
              include_archived: Boolean(args["include_archived"]),
              tag: args["tag"] as string | undefined,
              type: args["type"] as string | undefined,
              limit: args["limit"] as number | undefined,
            }),
          );
        case "wiki_get": {
          const found = await service.getPage(
            actor,
            { id: args["id"] as string | undefined, title: args["title"] as string | undefined },
            {
              start_line: args["start_line"] as number | undefined,
              end_line: args["end_line"] as number | undefined,
              at_revision: args["at_revision"] as number | undefined,
            },
          );
          if (!found) {
            return errJson(new VellumError("NOT_FOUND", "Wiki page not found"));
          }
          const p = found.page;
          return okJson({
            id: p.id,
            title: p.title,
            status: p.archived ? "archived" : "active",
            revision: p.bodyRevision,
            meta_revision: p.metaRevision,
            body_revision: p.bodyRevision,
            tags: p.tags,
            meta: {
              ...(p.summary ? { summary: p.summary } : {}),
              type: p.type,
              ...(p.sources.length ? { sources: p.sources } : {}),
              ...(p.collections.length ? { collections: p.collections } : {}),
            },
            body: p.body,
            start_line: found.start_line,
            end_line: found.end_line,
            total_lines: found.total_lines,
            has_more: found.has_more,
            created_at: p.created,
            updated_at: p.updated,
            created_by: p.createdBy,
            updated_by: p.updatedBy,
          });
        }
        case "wiki_versions":
          return okJson({ items: await service.listVersions(actor, String(args["id"] ?? "")) });
        case "wiki_create":
          return okJson(
            await service.createPage(actor, {
              id: args["id"] as string | undefined,
              title: String(args["title"] ?? ""),
              body: String(args["body"] ?? ""),
              summary: args["summary"] as string | undefined,
              type: args["type"] as string | undefined,
              tags: args["tags"] as string[] | undefined,
              sources: args["sources"] as string[] | undefined,
              collections: args["collections"] as string[] | undefined,
              request_id: args["request_id"] as string | undefined,
            }),
          );
        case "wiki_update":
          return okJson(
            await service.updatePage(actor, String(args["id"] ?? ""), {
              expected_revision: args["expected_revision"] as number | undefined,
              expected_meta_revision: args["expected_meta_revision"] as number | undefined,
              expected_body_revision: args["expected_body_revision"] as number | undefined,
              title: args["title"] as string | undefined,
              body: args["body"] as string | undefined,
              edits: args["edits"] as Array<{ old: string; new: string }> | undefined,
              summary: args["summary"] as string | null | undefined,
              type: args["type"] as string | null | undefined,
              tags: args["tags"] as string[] | undefined,
              sources: args["sources"] as string[] | null | undefined,
              collections: args["collections"] as string[] | null | undefined,
              status: args["status"] as "active" | "archived" | undefined,
              maintenance: args["maintenance"] as boolean | undefined,
            }),
          );
        case "wiki_delete":
          await service.deletePage(actor, String(args["id"] ?? ""), Number(args["expected_revision"]));
          return okJson({ ok: true, id: String(args["id"] ?? ""), deleted: true });
        default:
          return errJson(new VellumError("INVALID_INPUT", `Unknown tool: ${name}`));
      }
    } catch (err) {
      return errJson(err);
    }
  });

  return server;
}
