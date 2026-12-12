import type { Page } from "./store.js";

/** 默认收藏夹 id。UI 目前只有「收藏 / 取消收藏」；多收藏夹只需扩 id 集合，存储结构不变。 */
export const DEFAULT_COLLECTION = "default";

export interface HomeItem {
  id: string;
  title: string;
  summary: string;
  type: string;
  tags: string[];
  updated: string;
  updatedBy: string;
  favorite: boolean;
}

const item = (p: Page): HomeItem => ({ id: p.id, title: p.title, summary: p.summary, type: p.type, tags: p.tags, updated: p.updated, updatedBy: p.updatedBy, favorite: p.collections.includes(DEFAULT_COLLECTION) });
const byUpdated = (a: Page, b: Page) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id);

/** 首页按更新时间取最近页面。 */
export function recentPages(pages: Page[], limit = 60) {
  const visible = pages.filter((p) => !p.archived);
  visible.sort(byUpdated);
  return { total: visible.length, items: visible.slice(0, limit).map(item) };
}

/** 收藏夹里的页，全量、不受最近 N 条限制；归档页不出现。 */
export function favoritePages(pages: Page[]): HomeItem[] {
  return pages.filter((p) => !p.archived && p.collections.includes(DEFAULT_COLLECTION)).sort(byUpdated).map(item);
}

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
function dayOf(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return Number.isNaN(d.getTime()) ? "" : DAY.format(d);
}

export interface DayGroup<T> {
  /** YYYY-MM-DD（Asia/Shanghai）；时间不可解析时为 "" */
  day: string;
  /** 今天 / 昨天 / 日期本身 */
  label: string;
  items: T[];
}

/** 按更新日期分组，近的在前，组内保持传入顺序；今天 / 昨天用相对标签，其余用日期。 */
export function groupByDay<T extends { updated: string }>(items: T[], now: Date = new Date()): DayGroup<T>[] {
  const today = dayOf(now);
  const yesterday = dayOf(new Date(now.getTime() - 86400_000));
  const groups = new Map<string, T[]>();
  for (const it of items) {
    const key = dayOf(it.updated);
    const bucket = groups.get(key);
    if (bucket) bucket.push(it);
    else groups.set(key, [it]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, list]) => ({ day, label: day === today ? "今天" : day === yesterday ? "昨天" : day || "未知日期", items: list }));
}
