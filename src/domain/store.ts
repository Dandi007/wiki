import type { DocRecord } from "@dandi007/vellum";
import { parseLinks, type WikiLink } from "./links.js";
import { serializePage, type Frontmatter } from "./page.js";

export interface Page {
  id: string;
  title: string;
  summary: string;
  type: string;
  tags: string[];
  sources: string[];
  collections: string[];
  created: string;
  updated: string;
  createdBy: string;
  updatedBy: string;
  revision: number;
  metaRevision: number;
  bodyRevision: number;
  frontmatter: Frontmatter;
  body: string;
  raw: string;
  links: WikiLink[];
  error: string | null;
  archived: boolean;
}

export interface Backlink {
  fromId: string;
  fromTitle: string;
}

export type StoreStats = Record<string, number> & {
  pages: number;
  archived: number;
  links: number;
  broken: number;
};

/** Per-tenant read-only graph interface consumed by web views & related-content helpers. */
export interface Store {
  all(): Page[];
  get(id: string): Page | null;
  getByTitle(title: string): Page | null;
  resolveTitle(title: string): string | null;
  backlinksOf(id: string): Backlink[];
  brokenTargetsOf(): Map<string, Backlink[]>;
  stats(): StoreStats;
}

export function pageFromDoc(d: DocRecord): Page {
  const m = d.meta ?? {};
  const summary = typeof m["summary"] === "string" ? m["summary"] : "";
  const type = typeof m["type"] === "string" && m["type"].trim() ? m["type"] : "卡片";
  const sources = Array.isArray(m["sources"]) ? m["sources"].filter((x): x is string => typeof x === "string") : [];
  const collections = Array.isArray(m["collections"])
    ? m["collections"].filter((x): x is string => typeof x === "string")
    : [];
  const { summary: _s, type: _t, sources: _src, collections: _c, request_id: _rid, ...rest } = m;

  const frontmatter: Frontmatter = {
    id: d.id,
    title: d.title,
    ...(summary ? { 摘要: summary } : {}),
    类型: type,
    ...(d.tags.length ? { tags: d.tags } : {}),
    ...(sources.length ? { sources } : {}),
    created: d.createdAt,
    updated: d.updatedAt,
    ...rest,
  };

  return {
    id: d.id,
    title: d.title,
    summary,
    type,
    tags: d.tags,
    sources,
    collections,
    created: d.createdAt,
    updated: d.updatedAt,
    createdBy: d.createdBy,
    updatedBy: d.updatedBy,
    revision: d.bodyRevision,
    metaRevision: d.metaRevision,
    bodyRevision: d.bodyRevision,
    frontmatter,
    body: d.body,
    raw: serializePage(frontmatter, d.body),
    links: parseLinks(d.body),
    error: null,
    archived: d.archived,
  };
}

export class TenantPageGraph implements Store {
  private readonly byId = new Map<string, Page>();
  private readonly byTitle = new Map<string, Page>();
  private readonly backlinks = new Map<string, Backlink[]>();
  private readonly brokenTargets = new Map<string, Backlink[]>();
  private linkCount = 0;

  constructor(pages: Page[]) {
    for (const p of pages) {
      this.byId.set(p.id, p);
      if (!p.archived) {
        this.byTitle.set(p.title, p);
      } else if (!this.byTitle.has(p.title)) {
        this.byTitle.set(p.title, p);
      }
    }

    for (const p of pages) {
      if (p.archived) continue;
      const seenTargets = new Set<string>();
      for (const link of p.links) {
        this.linkCount += 1;
        const resolved = link.pageId ? this.byId.get(link.pageId) : this.byTitle.get(link.target);
        if (resolved && !resolved.archived) {
          if (resolved.id === p.id || seenTargets.has(resolved.id)) continue;
          seenTargets.add(resolved.id);
          const list = this.backlinks.get(resolved.id) ?? [];
          list.push({ fromId: p.id, fromTitle: p.title });
          this.backlinks.set(resolved.id, list);
        } else if (link.target) {
          const list = this.brokenTargets.get(link.target) ?? [];
          list.push({ fromId: p.id, fromTitle: p.title });
          this.brokenTargets.set(link.target, list);
        }
      }
    }
  }

  all(): Page[] {
    return [...this.byId.values()];
  }

  get(id: string): Page | null {
    return this.byId.get(id) ?? null;
  }

  getByTitle(title: string): Page | null {
    return this.byTitle.get(title) ?? null;
  }

  resolveTitle(title: string): string | null {
    return this.byTitle.get(title)?.id ?? null;
  }

  backlinksOf(id: string): Backlink[] {
    return this.backlinks.get(id) ?? [];
  }

  brokenTargetsOf(): Map<string, Backlink[]> {
    return this.brokenTargets;
  }

  stats(): StoreStats {
    let archived = 0;
    for (const p of this.byId.values()) {
      if (p.archived) archived += 1;
    }
    return {
      pages: this.byId.size - archived,
      archived,
      links: this.linkCount,
      broken: this.brokenTargets.size,
    };
  }
}
