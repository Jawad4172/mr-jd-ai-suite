import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

export interface DownloadJobRecord {
  id: string;
  url: string;
  platform: string;
  title: string;
  author: string;
  thumbnail: string;
  duration: number; // in seconds
  requested_quality: string;
  remove_watermark?: number; // 0 or 1
  subfolder?: string;
  status: 'queued' | 'active' | 'completed' | 'failed' | 'paused' | 'cancelled';
  progress: number; // 0 - 100
  speed: string; // e.g. "4.2 MiB/s"
  eta: string; // e.g. "00:15"
  downloaded_bytes: number;
  total_bytes: number;
  file_path: string | null;
  file_size: number;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface HistoryRecord {
  id: string;
  job_id: string;
  title: string;
  platform: string;
  author: string;
  duration: number;
  quality: string;
  file_path: string;
  file_size: number;
  downloaded_at: string;
}

class DatabaseService {
  private db: DatabaseSync;

  constructor() {
    this.db = new DatabaseSync(config.dbPath);
    this.init();
  }

  private init() {
    // Check and add column if migrating existing database
    try {
      this.db.exec(`ALTER TABLE jobs ADD COLUMN remove_watermark INTEGER DEFAULT 0;`);
    } catch {
      // Column already exists
    }
    try {
      this.db.exec(`ALTER TABLE jobs ADD COLUMN subfolder TEXT DEFAULT '';`);
    } catch {
      // Column already exists
    }

    // Enable WAL mode and busy timeout for high performance concurrent reads and writes
    this.db.exec(`PRAGMA journal_mode = WAL;`);
    this.db.exec(`PRAGMA busy_timeout = 10000;`);

    // Schema definition
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        platform TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT DEFAULT '',
        thumbnail TEXT DEFAULT '',
        duration INTEGER DEFAULT 0,
        requested_quality TEXT NOT NULL,
        remove_watermark INTEGER DEFAULT 0,
        subfolder TEXT DEFAULT '',
        status TEXT NOT NULL,
        progress REAL DEFAULT 0,
        speed TEXT DEFAULT '',
        eta TEXT DEFAULT '',
        downloaded_bytes INTEGER DEFAULT 0,
        total_bytes INTEGER DEFAULT 0,
        file_path TEXT,
        file_size INTEGER DEFAULT 0,
        error_message TEXT,
        created_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
      CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at);

      CREATE TABLE IF NOT EXISTS history (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        title TEXT NOT NULL,
        platform TEXT NOT NULL,
        author TEXT DEFAULT '',
        duration INTEGER DEFAULT 0,
        quality TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size INTEGER DEFAULT 0,
        downloaded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_history_downloaded_at ON history(downloaded_at DESC);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  public createJob(job: DownloadJobRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO jobs (
        id, url, platform, title, author, thumbnail, duration,
        requested_quality, remove_watermark, subfolder, status, progress, speed, eta,
        downloaded_bytes, total_bytes, file_path, file_size,
        error_message, created_at, completed_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?
      )
    `);
    stmt.run(
      job.id,
      job.url,
      job.platform,
      job.title,
      job.author,
      job.thumbnail,
      job.duration,
      job.requested_quality,
      job.remove_watermark ?? 0,
      job.subfolder || '',
      job.status,
      job.progress,
      job.speed,
      job.eta,
      job.downloaded_bytes,
      job.total_bytes,
      job.file_path,
      job.file_size,
      job.error_message,
      job.created_at,
      job.completed_at
    );
  }

  public getJob(id: string): DownloadJobRecord | null {
    const stmt = this.db.prepare(`SELECT * FROM jobs WHERE id = ?`);
    const row = stmt.get(id);
    return (row as unknown as DownloadJobRecord) || null;
  }

  public listJobs(): DownloadJobRecord[] {
    const stmt = this.db.prepare(`SELECT * FROM jobs ORDER BY created_at DESC`);
    return stmt.all() as unknown as DownloadJobRecord[];
  }

  public listActiveOrQueuedJobs(): DownloadJobRecord[] {
    const stmt = this.db.prepare(`
      SELECT * FROM jobs 
      WHERE status IN ('queued', 'active') 
      ORDER BY created_at ASC
    `);
    return stmt.all() as unknown as DownloadJobRecord[];
  }

  public updateJobProgress(
    id: string,
    progress: number,
    speed: string,
    eta: string,
    downloaded_bytes: number,
    total_bytes: number
  ): void {
    try {
      const stmt = this.db.prepare(`
        UPDATE jobs 
        SET progress = ?, speed = ?, eta = ?, downloaded_bytes = ?, total_bytes = ?
        WHERE id = ?
      `);
      stmt.run(progress, speed, eta, downloaded_bytes, total_bytes, id);
    } catch {
      // Ignore transient locks during high-frequency download progress chunks
    }
  }

  public updateJobStatus(
    id: string,
    status: DownloadJobRecord['status'],
    updates: Partial<DownloadJobRecord> = {}
  ): void {
    const fields = ['status = ?'];
    const values: (string | number | null)[] = [status];

    if (updates.file_path !== undefined) {
      fields.push('file_path = ?');
      values.push(updates.file_path);
    }
    if (updates.file_size !== undefined) {
      fields.push('file_size = ?');
      values.push(updates.file_size);
    }
    if (updates.error_message !== undefined) {
      fields.push('error_message = ?');
      values.push(updates.error_message);
    }
    if (updates.completed_at !== undefined) {
      fields.push('completed_at = ?');
      values.push(updates.completed_at);
    }
    if (updates.progress !== undefined) {
      fields.push('progress = ?');
      values.push(updates.progress);
    }

    values.push(id);
    const sql = `UPDATE jobs SET ${fields.join(', ')} WHERE id = ?`;
    try {
      const stmt = this.db.prepare(sql);
      stmt.run(...values);
    } catch (err: any) {
      console.warn('[DB Status Update Error]', err?.message);
    }
  }

  public addHistory(record: HistoryRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO history (
        id, job_id, title, platform, author, duration, quality, file_path, file_size, downloaded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      record.id,
      record.job_id,
      record.title,
      record.platform,
      record.author,
      record.duration,
      record.quality,
      record.file_path,
      record.file_size,
      record.downloaded_at
    );
  }

  public listHistory(): HistoryRecord[] {
    const stmt = this.db.prepare(`SELECT * FROM history ORDER BY downloaded_at DESC`);
    return stmt.all() as unknown as HistoryRecord[];
  }

  public deleteHistory(id: string): void {
    const stmt = this.db.prepare(`DELETE FROM history WHERE id = ?`);
    stmt.run(id);
  }

  public clearAllHistory(): void {
    this.db.exec(`DELETE FROM history;`);
  }

  public clearCompletedJobs(): void {
    this.db.exec(`DELETE FROM jobs WHERE status = 'completed';`);
  }

  public clearAllJobs(): void {
    this.db.exec(`DELETE FROM jobs;`);
  }

  public retryAllFailedJobs(): number {
    const stmt = this.db.prepare(`
      UPDATE jobs 
      SET status = 'queued', error_message = null, progress = 0, completed_at = null
      WHERE status IN ('failed', 'cancelled')
    `);
    const info = stmt.run();
    return Number(info.changes);
  }

  public getSetting(key: string, defaultValue: string = ''): string {
    const stmt = this.db.prepare(`SELECT value FROM settings WHERE key = ?`);
    const row = stmt.get(key) as { value: string } | undefined;
    return row ? row.value : defaultValue;
  }

  public setSetting(key: string, value: string): void {
    const stmt = this.db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    stmt.run(key, value);
  }
}

export const db = new DatabaseService();
