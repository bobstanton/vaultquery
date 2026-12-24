import type { Database, SqlJsStatic } from 'sql.js';
import type { ProviderImage } from '../Providers/ProviderStorage';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';

interface OpenImage {
  owner: Database;
  path: string;
  alias: string;
  attached: boolean;
}

export class DatabaseAttachments {
  private readonly open = new Map<string, OpenImage>();
  private views: NonNullable<ProviderImage['views']> = [];
  private timer?: number;

  public constructor(private readonly idle: () => boolean, private readonly invalidate: () => void) {}

  public beforeWrite(db: Database): void {
    if (!this.open.size || ![...this.open.values()].some(entry => entry.attached)) return;
    this.invalidate();
    this.detach(db, new Set());
  }

  public async prepare(db: Database, sqlite: SqlJsStatic, images: ProviderImage[] = []): Promise<void> {
    if (!images.length && !this.open.size) return;
    if (images.length > 10) throw new Error('A single query can use at most 10 attached databases, including separate provider databases.');
    const wanted = new Set(images.map(image => image.id));
    const views = images[0]?.views ?? [];
    const changed = images.some(image => !this.open.get(image.id)?.attached)
      || [...this.open].some(([id, entry]) => entry.attached && !wanted.has(id))
      || views.length !== this.views.length || views.some((view, index) => view.sql !== this.views[index].sql);

    if (!changed && !images.length) return;
    if (this.timer !== undefined) self.clearTimeout(this.timer);

    try {
      if (!changed) return;
      this.invalidate();
      this.detach(db, wanted);

      for (const image of images) {
        let entry = this.open.get(image.id);

        if (!entry) {
          const owner = new sqlite.Database(new Uint8Array(await image.file.arrayBuffer()));
          const path = owner.exec('PRAGMA database_list')[0]?.values[0]?.[2];

          if (typeof path !== 'string' || !path) {
            owner.close();

            throw new Error('SQLite could not open the provider database.');
          }

          entry = { owner, path, alias: image.alias ?? '_vq_provider_db_' + image.id.replace(/-/g, ''), attached: false };
          this.open.set(image.id, entry);
        }

        if (entry.attached) continue;
        db.run('ATTACH DATABASE ? AS ?', [entry.path, entry.alias]);
        entry.attached = true;
      }

      for (const view of views) {
        if (!/^CREATE VIEW /i.test(view.sql)) throw new Error('Invalid provider table view.');
        db.run(view.sql.replace(/^CREATE VIEW /i, 'CREATE TEMP VIEW '));
        this.views.push(view);
      }
    } finally {
      if (this.open.size) this.scheduleRelease(db);
    }
  }

  private scheduleRelease(db: Database): void {
    this.timer = self.setTimeout(() => {
      if (!this.idle()) {
        this.scheduleRelease(db);

        return;
      }

      try {
        if ([...this.open.values()].some(entry => entry.attached)) this.invalidate();
        this.detach(db, new Set());
        this.close();
      } catch {
        this.scheduleRelease(db);
      }
    }, 60000);
  }

  private detach(db: Database, keep: Set<string>): void {
    for (const view of this.views) db.run('DROP VIEW IF EXISTS temp.' + quoteIdentifier(view.name));
    this.views = [];

    for (const [id, entry] of this.open) {
      if (keep.has(id)) continue;
      if (entry.attached) db.run('DETACH DATABASE ?', [entry.alias]);
      entry.attached = false;

      if (keep.size) {
        entry.owner.close();
        this.open.delete(id);
      }
    }
  }

  public close(): void {
    if (this.timer !== undefined) self.clearTimeout(this.timer);
    this.views = [];
    for (const { owner } of this.open.values()) owner.close();
    this.open.clear();
  }
}
