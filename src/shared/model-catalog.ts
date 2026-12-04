import type { ModelCatalogState } from "./chat-send-performance.ts";

const catalogTtlMs = 300_000;

export interface CatalogModel {
  id: string;
  name: string;
  provider?: string;
  credits?: string;
}
/** One cache per plugin/source, shared by every chat window. Failed refreshes retain rows. */
export class ModelCatalog {
  private key = "";
  private rows: CatalogModel[] = [];
  private loadedAt = 0;
  private pending?: Promise<CatalogModel[]>;
  private generation = 0;
  seed(key: string, rows: CatalogModel[]) {
    if (this.key === key) return;
    this.key = key;
    this.generation++;
    this.rows = rows;
    this.loadedAt = 0;
    this.pending = undefined;
  }
  peek() {
    return this.rows.map((row) => ({ ...row }));
  }
  state(): ModelCatalogState {
    if (this.pending) return "refreshing";
    if (!this.loadedAt) return "cold";
    return Date.now() - this.loadedAt < catalogTtlMs ? "fresh" : "expired";
  }
  refresh(load: () => Promise<CatalogModel[]>, force = false) {
    if (this.pending) return this.pending;
    if (!force && this.loadedAt && Date.now() - this.loadedAt < catalogTtlMs)
      return Promise.resolve(this.peek());
    const generation = this.generation;
    const pending = Promise.resolve()
      .then(load)
      .then((rows) => {
        if (this.generation !== generation) return this.peek();
        this.rows = rows;
        this.loadedAt = Date.now();
        return this.peek();
      })
      .finally(() => {
        if (this.pending === pending) this.pending = undefined;
      });
    this.pending = pending;
    return pending;
  }
  invalidate() {
    this.generation++;
    this.key = "";
    this.rows = [];
    this.loadedAt = 0;
    this.pending = undefined;
  }
}
