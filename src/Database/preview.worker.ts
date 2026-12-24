import initSqlJs, { type Database } from 'sql.js';
import { databaseSchema } from './InspectDatabase';
import { previewPage, type PreviewRequest, type PreviewResponse } from './DatabasePreview';

let db: Database | undefined;

async function handle(request: PreviewRequest): Promise<PreviewResponse> {
  if ('data' in request) {
    const sql = await initSqlJs({ wasmBinary: request.wasmBinary });

    db = new sql.Database(new Uint8Array(request.data));

    return { schema: databaseSchema(db) };
  }

  if (!db) throw new Error('Database unavailable.');

  return previewPage(db, request);
}

self.onmessage = (event: MessageEvent<PreviewRequest>) => {
  void handle(event.data).then(response => self.postMessage(response))
    .catch((error: unknown) => self.postMessage({ error: error instanceof Error ? error.message : String(error) }));
};

export default function createPreviewWorker(): Worker {
  throw new Error('SQLite preview worker was not bundled.');
}
