[简体中文](./README.md) | **English**

# Wiki

> An open-source, multi-tenant, agent-native Wiki combining an MCP writing surface and a minimalist deep-reading Web UI, powered by [Vellum](https://github.com/Dandi007/vellum) (SQLite & PostgreSQL 16).

---

## Core Idea

Wiki is built around a clean division of labor—**AI agents author and curate; humans read, favorite, and explore**:

- **Single unified service**: embeds `@dandi007/vellum` directly in-process—no separate storage daemon, no full-dump memory mirror, no 10-second polling lag.
- **Zero-ops local & multi-tenant production**:
  - Defaults to embedded **SQLite WAL** for local open-source users;
  - Switches seamlessly to stock **PostgreSQL 16+** in production (safely sharing one PG cluster with [Folio](https://github.com/Dandi007/folio) via `(tenant, namespace)` isolation).
- **End-to-end multi-tenancy**: MCP tokens, REST endpoints, web pages, backlink graphs, favorites (`maintenance: true`, never colliding with concurrent body edits), and reading positions are strictly isolated per `tenant`.
- **Focused deep-reading UX**: light/sepia/dark themes, sticky desktop TOC, Mermaid, KaTeX, `parse5`-sanitized inline SVG, sandboxed `html-interactive` iframes, `[[wikilink]]` backlinks, and PWA offline support.

---

## Surfaces

| Entry | Purpose | Auth |
|---|---|---|
| `POST /mcp` (and `--stdio`) | Agent protocol: `wiki_list`, `wiki_search`, `wiki_get`, `wiki_create`, `wiki_update`, `wiki_delete`, `wiki_versions` | Bearer token (`vellum.tokens`, `read\|write` + optional `namespaces`) |
| `POST /v1/ops/wiki.*` | Ingestion & batch curation REST (indexed `sources` dedup + idempotent `request_id`) | Bearer token |
| `/`, `/w/:id`, `/p/:title`, `/search` | Human reader UI (only write-back: ★ favorite via `maintenance: true` on `meta.collections`) | Reverse-proxy HMAC headers (`X-Auth-User-Id` + `X-Auth-Sig` → `tenant` map) or local single-user mode |
| `GET /healthz`, `/metrics` | Health probe & Prometheus metrics | Public |

---

## Documentation

- [PHILOSOPHY.en.md](./PHILOSOPHY.en.md) ([简体中文](./PHILOSOPHY.md)) — Agent-native knowledge base philosophy & rendering security invariants
- [spec/architecture.en.md](./spec/architecture.en.md) ([简体中文](./spec/architecture.md)) — Vellum mapping, multi-tenant auth, MCP/REST contracts, Web reader, migration CLI, and pure-Docker dual-driver E2E specification
