import { createHash, randomBytes } from "node:crypto";
import {
  VellumError,
  type ActorContext,
  type EditOp,
  type ExportEntryRow,
  type SearchResult,
  type SnapshotMetaRecord,
  type Vellum,
} from "@dandi007/vellum";
import { DEFAULT_COLLECTION } from "./domain/recent-pages.js";
import { pageFromDoc, TenantPageGraph, type Page } from "./domain/store.js";

export const WIKI_NAMESPACE = "wiki";
export const WIKI_UI_NAMESPACE = "wiki-ui";
export const WIKI_OP_NAMESPACE = "wiki-op";
export const WIKI_MAX_BODY_BYTES = 8 * 1024 * 1024;
export const MAX_SUMMARY_CHARS = 160;
const REJECT_HEAD_RE = /^\s*(---\s*\n|template\s*:)/;
const PAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function opDocId(requestId: string): string {
  return `op-${createHash("sha256").update(requestId, "utf8").digest("hex").slice(0, 32)}`;
}

function assertWikiNamespaceAccess(actor: ActorContext, requireWrite = false): void {
  if (actor.namespaces !== undefined && !actor.namespaces.includes(WIKI_NAMESPACE)) {
    throw new VellumError("FORBIDDEN", `Credential is not authorized for namespace '${WIKI_NAMESPACE}'`);
  }
  if (requireWrite && actor.scope !== "write") {
    throw new VellumError("FORBIDDEN", "Write scope is required");
  }
}

export interface WikiPageSummary {
  id: string;
  title: string;
  status: "active" | "archived";
  revision: number;
  metaRevision: number;
  tags: string[];
  updated_at: string;
  meta: {
    summary?: string;
    type?: string;
    sources?: string[];
    collections?: string[];
  };
}

export interface WikiCreateInput {
  id?: string;
  title: string;
  body: string;
  summary?: string;
  type?: string;
  tags?: string[];
  sources?: string[];
  collections?: string[];
  request_id?: string;
}

export interface WikiUpdateInput {
  expected_revision?: number;
  expected_meta_revision?: number;
  expected_body_revision?: number;
  title?: string;
  body?: string;
  edits?: EditOp[];
  summary?: string | null;
  type?: string | null;
  tags?: string[];
  sources?: string[] | null;
  collections?: string[] | null;
  status?: "active" | "archived";
  maintenance?: boolean;
}

export interface WikiWriteReceipt {
  ok: true;
  id: string;
  revision: number;
  meta_revision: number;
  body_revision: number;
  replayed: boolean;
}

export interface UiState {
  lastPage: { pageId: string; ratio: number; at: string } | null;
}

function validateWikiBody(body: string): void {
  if (typeof body !== "string" || body.trim().length === 0) {
    throw new VellumError("INVALID_INPUT", "Wiki page body must be non-empty", { field: "body" });
  }
  if (REJECT_HEAD_RE.test(body)) {
    throw new VellumError(
      "INVALID_INPUT",
      "Body must not start with YAML frontmatter (---) or template: lines; pass summary/type/sources/tags as metadata fields",
      { field: "body" },
    );
  }
}

function validateSummary(summary: unknown): string | undefined {
  if (summary === undefined || summary === null) return undefined;
  if (typeof summary !== "string") {
    throw new VellumError("INVALID_INPUT", "summary must be a string", { field: "summary" });
  }
  const trimmed = summary.replace(/[\r\n]+/g, " ").trim();
  if (trimmed.length > MAX_SUMMARY_CHARS) {
    throw new VellumError("INVALID_INPUT", `summary must be <= ${MAX_SUMMARY_CHARS} characters`, { field: "summary" });
  }
  return trimmed;
}

function validateStringArray(v: unknown, field: string): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
    throw new VellumError("INVALID_INPUT", `${field} must be an array of strings`, { field });
  }
  return [...new Set(v.map((x) => x.trim()).filter(Boolean))];
}

function generateWikiId(): string {
  return `w-${randomBytes(3).toString("hex")}`;
}

export class WikiService {
  private readonly graphCache = new Map<string, TenantPageGraph>();
  private readonly graphGen = new Map<string, number>();

  constructor(readonly vellum: Vellum) {}

  invalidateTenantGraph(tenant: string): void {
    this.graphGen.set(tenant, (this.graphGen.get(tenant) ?? 0) + 1);
    this.graphCache.delete(tenant);
  }

  /** Lazily build and cache the link/backlink graph strictly for a single tenant (generation-guarded against write races). */
  async getTenantGraph(actor: ActorContext): Promise<TenantPageGraph> {
    const cached = this.graphCache.get(actor.tenant);
    if (cached) return cached;

    const gen = this.graphGen.get(actor.tenant) ?? 0;
    const docs = this.vellum.docs(WIKI_NAMESPACE);
    const pages: Page[] = [];
    let cursor: string | undefined;
    for (;;) {
      const batch = await docs.listDocs(actor, { includeArchived: true, limit: 500, cursor });
      for (const item of batch.items) {
        const full = await docs.getDoc(actor, item.id, {
          maxLines: Number.MAX_SAFE_INTEGER,
          maxBytes: Number.MAX_SAFE_INTEGER,
        });
        if (full) pages.push(pageFromDoc(full));
      }
      if (!batch.nextCursor) break;
      cursor = batch.nextCursor;
    }

    const graph = new TenantPageGraph(pages);
    if ((this.graphGen.get(actor.tenant) ?? 0) === gen) {
      this.graphCache.set(actor.tenant, graph);
    }
    return graph;
  }

  async listPages(
    actor: ActorContext,
    opts?: {
      status?: "active" | "archived";
      tag?: string;
      type?: string;
      source?: string;
      limit?: number;
      cursor?: string;
    },
  ): Promise<{ items: WikiPageSummary[]; next_cursor: string | null }> {
    const docs = this.vellum.docs(WIKI_NAMESPACE);
    const metaFilter: Record<string, unknown> = {};
    if (opts?.type) metaFilter["type"] = opts.type;
    if (opts?.source) metaFilter["sources"] = [opts.source];

    const res = await docs.listDocs(actor, {
      archived: opts?.status === "archived" ? true : opts?.status === "active" ? false : undefined,
      includeArchived: opts?.status === "archived",
      tag: opts?.tag,
      metaFilter: Object.keys(metaFilter).length > 0 ? metaFilter : undefined,
      limit: Math.min(500, Math.max(1, opts?.limit ?? 100)),
      cursor: opts?.cursor,
    });

    const items: WikiPageSummary[] = [];
    for (const d of res.items) {
      // Lightweight body revision lookup via entry files metadata
      const files = await this.vellum.entries(WIKI_NAMESPACE).listFiles(actor, d.id);
      const bodyRev = files.find((f) => f.filename === "content.md")?.revision ?? 1;
      const m = d.meta ?? {};
      items.push({
        id: d.id,
        title: d.title,
        status: d.archived ? "archived" : "active",
        revision: bodyRev,
        metaRevision: d.metaRevision,
        tags: d.tags,
        updated_at: d.updatedAt,
        meta: {
          ...(typeof m["summary"] === "string" ? { summary: m["summary"] } : {}),
          ...(typeof m["type"] === "string" ? { type: m["type"] } : {}),
          ...(Array.isArray(m["sources"]) ? { sources: m["sources"] as string[] } : {}),
          ...(Array.isArray(m["collections"]) ? { collections: m["collections"] as string[] } : {}),
        },
      });
    }

    return { items, next_cursor: res.nextCursor };
  }

  async searchPages(
    actor: ActorContext,
    opts: { query: string; include_archived?: boolean; tag?: string; type?: string; limit?: number },
  ): Promise<SearchResult> {
    const metaFilter = opts.type ? { type: opts.type } : undefined;
    return this.vellum.search(actor, {
      namespace: WIKI_NAMESPACE,
      query: opts.query,
      includeArchived: Boolean(opts.include_archived),
      tag: opts.tag,
      metaFilter,
      limit: Math.min(100, Math.max(1, opts.limit ?? 20)),
    });
  }

  async getPage(
    actor: ActorContext,
    idOrTitle: { id?: string; title?: string },
    opts?: { start_line?: number; end_line?: number; at_revision?: number; full?: boolean },
  ): Promise<{ page: Page; start_line: number; end_line: number; total_lines: number; has_more: boolean } | null> {
    const docs = this.vellum.docs(WIKI_NAMESPACE);
    const readOpts = opts?.full
      ? { maxLines: Number.MAX_SAFE_INTEGER, maxBytes: Number.MAX_SAFE_INTEGER, atRevision: opts.at_revision }
      : { startLine: opts?.start_line, endLine: opts?.end_line, atRevision: opts?.at_revision };

    let doc = null;
    if (idOrTitle.id) {
      doc = await docs.getDoc(actor, idOrTitle.id, readOpts);
    } else if (idOrTitle.title) {
      const found = await docs.getDocByTitle(actor, idOrTitle.title);
      if (found) {
        doc = opts?.start_line || opts?.end_line || opts?.at_revision || opts?.full
          ? await docs.getDoc(actor, found.id, readOpts)
          : found;
      }
    } else {
      throw new VellumError("INVALID_INPUT", "Either id or title is required", { field: "id" });
    }

    if (!doc) return null;
    return {
      page: pageFromDoc(doc),
      start_line: doc.startLine,
      end_line: doc.endLine,
      total_lines: doc.totalLines,
      has_more: doc.hasMore,
    };
  }

  async checkOperation(
    actor: ActorContext,
    requestId: string,
  ): Promise<{ state: "committed" | "not_found"; receipt?: { collection: "wiki_pages"; op: "create"; doc_id: string; revision: number } }> {
    assertWikiNamespaceAccess(actor, false);
    if (!requestId || typeof requestId !== "string") {
      throw new VellumError("INVALID_INPUT", "request_id is required", { field: "request_id" });
    }
    const opActor: ActorContext = { tenant: actor.tenant, actor: actor.actor, scope: "read", namespaces: [WIKI_OP_NAMESPACE] };
    const opEntry = await this.vellum.entries(WIKI_OP_NAMESPACE).getEntry(opActor, opDocId(requestId));
    if (opEntry && typeof opEntry.meta["doc_id"] === "string") {
      return {
        state: "committed",
        receipt: {
          collection: "wiki_pages",
          op: "create",
          doc_id: opEntry.meta["doc_id"],
          revision: Number(opEntry.meta["revision"]) || 1,
        },
      };
    }

    // Legacy fallback for pages migrated with meta.request_id before wiki-op receipts existed
    const found = await this.vellum.docs(WIKI_NAMESPACE).listDocs(actor, {
      includeArchived: true,
      metaFilter: { request_id: requestId },
      limit: 1,
    });
    const first = found.items[0];
    if (!first) return { state: "not_found" };
    const files = await this.vellum.entries(WIKI_NAMESPACE).listFiles(actor, first.id);
    const bodyRev = files.find((f) => f.filename === "content.md")?.revision ?? 1;
    return {
      state: "committed",
      receipt: { collection: "wiki_pages", op: "create", doc_id: first.id, revision: bodyRev },
    };
  }

  async createPage(actor: ActorContext, input: WikiCreateInput): Promise<WikiWriteReceipt> {
    assertWikiNamespaceAccess(actor, true);
    validateWikiBody(input.body);
    if (input.id !== undefined && !PAGE_ID_RE.test(input.id)) {
      throw new VellumError(
        "INVALID_INPUT",
        "Page id must start with an ASCII letter or digit and contain only ASCII letters, digits, '.', '_' or '-' (max 128 chars)",
        { field: "id" },
      );
    }
    const summary = validateSummary(input.summary);
    const sources = validateStringArray(input.sources, "sources");
    const collections = validateStringArray(input.collections, "collections");

    const meta: Record<string, unknown> = {
      type: typeof input.type === "string" && input.type.trim() ? input.type.trim() : "卡片",
      ...(summary ? { summary } : {}),
      ...(sources && sources.length > 0 ? { sources } : {}),
      ...(collections && collections.length > 0 ? { collections } : {}),
      ...(input.request_id ? { request_id: input.request_id } : {}),
    };

    const opActor: ActorContext = { tenant: actor.tenant, actor: actor.actor, scope: "write", namespaces: [WIKI_OP_NAMESPACE] };
    const pageId = input.id ?? generateWikiId();

    const runCreate = async (): Promise<WikiWriteReceipt> => {
      return this.vellum.withTransaction(async (tx) => {
        if (input.request_id) {
          const opId = opDocId(input.request_id);
          const existingOp = await tx.entries(WIKI_OP_NAMESPACE).getEntry(opActor, opId);
          if (existingOp && typeof existingOp.meta["doc_id"] === "string") {
            const doc = await tx.docs(WIKI_NAMESPACE).getDoc(actor, existingOp.meta["doc_id"]);
            if (doc) {
              return {
                ok: true,
                id: doc.id,
                revision: doc.bodyRevision,
                meta_revision: doc.metaRevision,
                body_revision: doc.bodyRevision,
                replayed: true,
              };
            }
          }
        }

        const created = await tx.docs(WIKI_NAMESPACE).createDoc(actor, {
          id: pageId,
          title: input.title,
          body: input.body,
          tags: input.tags,
          meta,
        });

        if (input.request_id) {
          const opId = opDocId(input.request_id);
          // Primary key (tenant, 'wiki-op', opId) atomically enforces at-most-once create per request_id even under concurrent retries
          await tx.entries(WIKI_OP_NAMESPACE).createEntry(opActor, {
            id: opId,
            title: opId,
            meta: {
              collection: "wiki_pages",
              op: "create",
              doc_id: created.id,
              revision: created.bodyRevision,
              request_id: input.request_id,
            },
          });
        }

        return {
          ok: true,
          id: created.id,
          revision: created.bodyRevision,
          meta_revision: created.metaRevision,
          body_revision: created.bodyRevision,
          replayed: false,
        };
      });
    };

    let receipt: WikiWriteReceipt;
    try {
      receipt = await runCreate();
    } catch (err) {
      if (input.request_id && err instanceof VellumError && (err.code === "REVISION_CONFLICT" || err.code === "TITLE_CONFLICT")) {
        const committed = await this.checkOperation(actor, input.request_id);
        if (committed.state === "committed" && committed.receipt) {
          const doc = await this.vellum.docs(WIKI_NAMESPACE).getDoc(actor, committed.receipt.doc_id);
          if (doc) {
            return {
              ok: true,
              id: doc.id,
              revision: doc.bodyRevision,
              meta_revision: doc.metaRevision,
              body_revision: doc.bodyRevision,
              replayed: true,
            };
          }
        }
      }
      throw err;
    }

    if (!receipt.replayed) {
      this.invalidateTenantGraph(actor.tenant);
    }
    return receipt;
  }

  async updatePage(actor: ActorContext, id: string, input: WikiUpdateInput): Promise<WikiWriteReceipt> {
    if (input.body !== undefined && input.edits !== undefined) {
      throw new VellumError("INVALID_INPUT", "body and edits are mutually exclusive", { field: "body" });
    }
    if (input.body !== undefined) {
      validateWikiBody(input.body);
    }

    const summary = input.summary === null ? null : validateSummary(input.summary);
    const sources = input.sources === null ? null : validateStringArray(input.sources, "sources");
    const collections = input.collections === null ? null : validateStringArray(input.collections, "collections");

    const hasMetaChanges =
      input.title !== undefined ||
      input.tags !== undefined ||
      input.status !== undefined ||
      input.summary !== undefined ||
      input.type !== undefined ||
      input.sources !== undefined ||
      input.collections !== undefined;
    const hasBodyChanges = input.body !== undefined || input.edits !== undefined;

    if (!hasMetaChanges && !hasBodyChanges) {
      throw new VellumError("INVALID_INPUT", "At least one field must be provided to update");
    }

    const result = await this.vellum.withTransaction(async (tx) => {
      const docs = tx.docs(WIKI_NAMESPACE);
      const current = await docs.getDoc(actor, id, {
        maxLines: Number.MAX_SAFE_INTEGER,
        maxBytes: Number.MAX_SAFE_INTEGER,
      });
      if (!current) {
        throw new VellumError("NOT_FOUND", `Wiki page '${id}' not found`);
      }

      let metaRev = current.metaRevision;
      let bodyRev = current.bodyRevision;

      if (hasMetaChanges) {
        const expectedMetaRev = input.expected_meta_revision ?? input.expected_revision;
        if (expectedMetaRev === undefined) {
          throw new VellumError("INVALID_INPUT", "expected_revision or expected_meta_revision is required", {
            field: "expected_revision",
          });
        }
        const metaMerge: Record<string, unknown> = {};
        if (input.summary !== undefined) metaMerge["summary"] = summary ?? null;
        if (input.type !== undefined) metaMerge["type"] = input.type === null ? null : input.type.trim() || "卡片";
        if (input.sources !== undefined) metaMerge["sources"] = sources ?? null;
        if (input.collections !== undefined) metaMerge["collections"] = collections ?? null;

        const updatedMeta = await docs.updateDocMeta(actor, id, {
          expectedRevision: expectedMetaRev,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(input.status !== undefined ? { archived: input.status === "archived" } : {}),
          ...(Object.keys(metaMerge).length > 0 ? { metaMerge } : {}),
          // Only allow maintenance=true (preserving updated_at) on metadata-only maintenance updates
          maintenance: !hasBodyChanges && Boolean(input.maintenance),
        });
        metaRev = updatedMeta.metaRevision;
      }

      if (hasBodyChanges) {
        const expectedBodyRev = input.expected_body_revision ?? input.expected_revision;
        if (expectedBodyRev === undefined) {
          throw new VellumError("INVALID_INPUT", "expected_revision or expected_body_revision is required", {
            field: "expected_revision",
          });
        }
        if (input.body !== undefined) {
          const r = await docs.writeDocBody(actor, id, {
            expectedRevision: expectedBodyRev,
            body: input.body,
            maintenance: false,
          });
          bodyRev = r.bodyRevision;
        } else if (input.edits !== undefined) {
          const r = await docs.editDocBody(actor, id, {
            expectedRevision: expectedBodyRev,
            edits: input.edits,
            maintenance: false,
          });
          bodyRev = r.bodyRevision;
          // Ensure edited body didn't introduce forbidden frontmatter
          const check = await docs.getDoc(actor, id, { startLine: 1, endLine: 3 });
          if (check && REJECT_HEAD_RE.test(check.body)) {
            throw new VellumError("INVALID_INPUT", "Edited body must not start with YAML frontmatter (---) or template:", {
              field: "edits",
            });
          }
        }
      }

      return { metaRev, bodyRev };
    });

    this.invalidateTenantGraph(actor.tenant);
    return {
      ok: true,
      id,
      revision: result.bodyRev,
      meta_revision: result.metaRev,
      body_revision: result.bodyRev,
      replayed: false,
    };
  }

  async toggleFavorite(actor: ActorContext, id: string, favorite: boolean): Promise<{ favorite: boolean; metaRevision: number }> {
    const docs = this.vellum.docs(WIKI_NAMESPACE);
    const current = await docs.getDoc(actor, id);
    if (!current || current.archived) {
      throw new VellumError("NOT_FOUND", `Wiki page '${id}' not found`);
    }
    const curCols = Array.isArray(current.meta["collections"])
      ? (current.meta["collections"] as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const nextCols = favorite
      ? [...new Set([...curCols, DEFAULT_COLLECTION])]
      : curCols.filter((x) => x !== DEFAULT_COLLECTION);

    const updated = await docs.updateDocMeta(actor, id, {
      expectedRevision: current.metaRevision,
      metaMerge: { collections: nextCols },
      maintenance: true,
    });
    this.invalidateTenantGraph(actor.tenant);
    return { favorite, metaRevision: updated.metaRevision };
  }

  async deletePage(actor: ActorContext, id: string, expectedMetaRevision: number): Promise<void> {
    await this.vellum.docs(WIKI_NAMESPACE).deleteDoc(actor, id, { expectedMetaRevision });
    this.invalidateTenantGraph(actor.tenant);
  }

  async listVersions(actor: ActorContext, id: string): Promise<SnapshotMetaRecord[]> {
    return this.vellum.docs(WIKI_NAMESPACE).listSnapshots(actor, id);
  }

  async *dumpTenantPages(actor: ActorContext): AsyncIterable<Record<string, unknown>> {
    for await (const row of this.vellum.exportRows({ tenant: actor.tenant, namespace: WIKI_NAMESPACE })) {
      if (row.kind !== "entry" || row.deletedAt !== null) continue;
      const e = row as ExportEntryRow;
      const content = e.files.find((f) => f.filename === "content.md" && f.deletedAt === null);
      if (!content) continue;
      yield {
        id: e.id,
        revision: content.revision,
        meta_revision: e.revision,
        title: e.title,
        body: content.body,
        tags: e.tags,
        status: e.archived ? "archived" : "active",
        meta: e.meta,
        created_at: e.createdAt,
        updated_at: e.updatedAt,
        created_by: e.createdBy,
        updated_by: e.updatedBy,
      };
    }
  }

  // Per-(tenant, actor) reading position persisted in Vellum namespace="wiki-ui"
  private uiDocId(actorId: string): string {
    return `ui-${createHash("sha256").update(actorId, "utf8").digest("hex").slice(0, 32)}`;
  }

  async getUiState(actor: ActorContext): Promise<UiState> {
    if (actor.namespaces !== undefined && !actor.namespaces.includes(WIKI_UI_NAMESPACE)) {
      return { lastPage: null };
    }
    const doc = await this.vellum.docs(WIKI_UI_NAMESPACE).getDoc(actor, this.uiDocId(actor.actor));
    if (!doc) return { lastPage: null };
    try {
      const parsed = JSON.parse(doc.body) as { pageId?: unknown; ratio?: unknown; at?: unknown };
      if (typeof parsed.pageId === "string" && PAGE_ID_RE.test(parsed.pageId) && typeof parsed.at === "string") {
        return {
          lastPage: {
            pageId: parsed.pageId,
            ratio: Math.min(1, Math.max(0, Number(parsed.ratio) || 0)),
            at: parsed.at,
          },
        };
      }
    } catch {
      // Ignore corrupt state
    }
    return { lastPage: null };
  }

  async setReadingPosition(actor: ActorContext, pageId: string, ratio: number): Promise<void> {
    if (!PAGE_ID_RE.test(pageId)) {
      throw new VellumError("INVALID_INPUT", "Invalid page_id", { field: "page_id" });
    }
    if (!Number.isFinite(ratio)) {
      throw new VellumError("INVALID_INPUT", "Invalid ratio", { field: "ratio" });
    }
    if (actor.scope !== "write") {
      throw new VellumError("FORBIDDEN", "Write scope is required to update reading state");
    }
    if (actor.namespaces !== undefined && !actor.namespaces.includes(WIKI_UI_NAMESPACE)) {
      throw new VellumError("FORBIDDEN", `Credential is not authorized for namespace '${WIKI_UI_NAMESPACE}'`);
    }
    const clamped = Math.min(1, Math.max(0, ratio));
    const payload = JSON.stringify({ pageId, ratio: clamped, at: new Date().toISOString() });
    const docId = this.uiDocId(actor.actor);
    const docs = this.vellum.docs(WIKI_UI_NAMESPACE);
    const existing = await docs.getDoc(actor, docId);
    if (!existing) {
      await docs.createDoc(actor, { id: docId, title: actor.actor, body: payload });
    } else {
      await docs.writeDocBody(actor, docId, { expectedRevision: existing.bodyRevision, body: payload });
    }
  }
}
