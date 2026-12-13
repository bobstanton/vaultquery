import type { Database, Statement } from 'sql.js';

export class StatementCache {
  private statements = new Map<string, Statement>();

  public constructor(private limit: number) {}

  public get size(): number {
    return this.statements.size;
  }

  public get(db: Database, sql: string): Statement {
    const cached = this.statements.get(sql);

    if (cached) {
      this.statements.delete(sql);
      this.statements.set(sql, cached);

      return cached;
    }

    const stmt = db.prepare(sql);

    this.statements.set(sql, stmt);

    if (this.statements.size > this.limit) {
      const oldest = this.statements.entries().next();

      if (!oldest.done) {
        const [firstKey, oldStmt] = oldest.value;

        oldStmt.free();
        this.statements.delete(firstKey);
      }
    }

    return stmt;
  }

  public freeAll(): void {
    for (const stmt of this.statements.values()) {
      stmt.free();
    }

    this.statements.clear();
  }
}
