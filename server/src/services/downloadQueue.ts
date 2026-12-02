import { spawn, ChildProcess } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { db, DownloadJobRecord } from '../db.js';
import { sanitizeFilename } from '../security.js';
import { detectPlatform } from './platformDetector.js';

type SseListener = (event: string, data: any) => void;

class DownloadQueueService {
  private activeJobs = new Map<string, { proc: ChildProcess; job: DownloadJobRecord }>();
  private sseClients = new Set<SseListener>();
  private isProcessing = false;

  constructor() {
    // Resume or reset any dangling active jobs from a previous server process restart
    this.recoverJobsOnStartup();
  }

  private recoverJobsOnStartup() {
    const activeOrQueued = db.listActiveOrQueuedJobs();
    for (const job of activeOrQueued) {
      if (job.status === 'active') {
        db.updateJobStatus(job.id, 'queued');
      }
    }
    // Kick off processing immediately if there are any queued jobs
    setImmediate(() => this.processNext());
  }

  public subscribe(listener: SseListener): () => void {
    this.sseClients.add(listener);
    return () => {
      this.sseClients.delete(listener);
    };
  }

  public broadcast(event: string, data: any) {
    for (const listener of this.sseClients) {
      try {
        listener(event, data);
      } catch (err) {
        // client disconnected or failed
      }
    }
  }

  public async enqueue(params: {
    url: string;
    title?: string;
    author?: string;
    thumbnail?: string;
    duration?: number;
    quality: string;
    remove_watermark?: number;
    subfolder?: string;
  }): Promise<DownloadJobRecord> {
    const id = randomUUID();
    const platform = detectPlatform(params.url);

    const job: DownloadJobRecord = {
      id,
      url: params.url,
      platform: platform.name,
      title: params.title || 'Downloading Media...',
      author: params.author || '',
      thumbnail: params.thumbnail || '',
      duration: params.duration || 0,
      requested_quality: params.quality || 'best',
      remove_watermark: params.remove_watermark ?? 0,
      subfolder: params.subfolder ? params.subfolder.trim() : '',
      status: 'queued',
      progress: 0,
      speed: '0 KiB/s',
      eta: '--:--',
      downloaded_bytes: 0,
      total_bytes: 0,
      file_path: null,
      file_size: 0,
      error_message: null,
      created_at: new Date().toISOString(),
      completed_at: null
    };

    db.createJob(job);
    this.broadcast('job_created', job);

    // Trigger queue worker asynchronously
    setImmediate(() => this.processNext());
    return job;
  }

  public async enqueueBulk(items: Array<{
    url: string;
    title?: string;
    author?: string;
    thumbnail?: string;
    duration?: number;
    quality: string;
    remove_watermark?: number;
    subfolder?: string;
  }>): Promise<DownloadJobRecord[]> {
    const created: DownloadJobRecord[] = [];
    for (const item of items) {
      const job = await this.enqueue(item);
      created.push(job);
    }
    return created;
  }

  public retry(id: string): boolean {
    const job = db.getJob(id);
    if (!job) return false;

    db.updateJobStatus(id, 'queued', {
      error_message: null,
      progress: 0,
      completed_at: null
    });

    this.broadcast('job_updated', { id, status: 'queued', progress: 0 });
    setImmediate(() => this.processNext());
    return true;
  }

  public cancel(id: string): boolean {
    const running = this.activeJobs.get(id);
    if (running) {
      try {
        running.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.activeJobs.delete(id);
    }

    const job = db.getJob(id);
    if (job) {
      db.updateJobStatus(id, 'cancelled', {
        error_message: 'Cancelled by user.'
      });
      this.broadcast('job_updated', { id, status: 'cancelled' });
      setImmediate(() => this.processNext());
      return true;
    }
    return false;
  }

  public pause(id: string): boolean {
    const running = this.activeJobs.get(id);
    if (running) {
      try {
        running.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.activeJobs.delete(id);
      db.updateJobStatus(id, 'paused');
      this.broadcast('job_updated', { id, status: 'paused' });
      setImmediate(() => this.processNext());
      return true;
    }
    return false;
  }

  public resume(id: string): boolean {
    const job = db.getJob(id);
    if (job && job.status === 'paused') {
      db.updateJobStatus(id, 'queued');
      this.broadcast('job_updated', { id, status: 'queued' });
      setImmediate(() => this.processNext());
      return true;
    }
    return false;
  }

  public retryAllFailed(): number {
    const count = db.retryAllFailedJobs();
    if (count > 0) {
      this.broadcast('queue_updated', {});
      setImmediate(() => this.processNext());
    }
    return count;
  }

  public clearCompleted(): void {
    db.clearCompletedJobs();
    this.broadcast('queue_cleared', {});
  }

  public clearAll(): void {
    for (const [id, active] of this.activeJobs.entries()) {
      try { active.proc.kill('SIGTERM'); } catch {}
    }
    this.activeJobs.clear();
    db.clearAllJobs();
    this.broadcast('queue_cleared', {});
  }

  public async processNext() {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      while (this.activeJobs.size < config.maxConcurrentDownloads) {
        const queuedJobs = db.listActiveOrQueuedJobs().filter((j) => j.status === 'queued');
        if (queuedJobs.length === 0) break;

        const nextJob = queuedJobs[0];
        this.startJob(nextJob);
      }
    } finally {
      this.isProcessing = false;
    }
  }

  private startJob(job: DownloadJobRecord) {
    db.updateJobStatus(job.id, 'active');
    this.broadcast('job_updated', { id: job.id, status: 'active' });

    const targetFolder = job.subfolder?.trim()
      ? path.join(config.downloadDir, sanitizeFilename(job.subfolder.trim()))
      : config.downloadDir;

    if (!fs.existsSync(targetFolder)) {
      try {
        fs.mkdirSync(targetFolder, { recursive: true });
      } catch {}
    }

    const safeTitle = sanitizeFilename(job.title || 'video');
    const outTemplate = path.join(targetFolder, `${safeTitle}_%(id)s.%(ext)s`);

    const args = [
      '--newline',
      '--no-colors',
      '--no-warnings',
      '--no-check-certificates',
      '--no-mtime',
      '--windows-filenames',
      '--trim-filenames', '70',
      '-S', 'vcodec:h264,res,fps',
      '-o', outTemplate
    ];

    if (config.ffmpegPath) {
      args.push('--ffmpeg-location', config.ffmpegPath);
    }

    if (config.nodePath) {
      args.push('--js-runtimes', `node:${config.nodePath}`);
    }

    if (config.cookiesFilePath) {
      args.push('--cookies', config.cookiesFilePath);
    }

    // Quality selection argument formatting
    const q = job.requested_quality.toLowerCase();
    if (q === 'audio') {
      args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
    } else if (q === '2160p' || q === '4k') {
      args.push('-f', 'bestvideo[height<=2160]+bestaudio/best[height<=2160]/best', '--merge-output-format', 'mp4');
    } else if (q === '1440p' || q === '2k') {
      args.push('-f', 'bestvideo[height<=1440]+bestaudio/best[height<=1440]/best', '--merge-output-format', 'mp4');
    } else if (q === '1080p') {
      args.push('-f', 'bestvideo[height<=1080]+bestaudio/best[height<=1080]/best', '--merge-output-format', 'mp4');
    } else if (q === '720p') {
      args.push('-f', 'bestvideo[height<=720]+bestaudio/best[height<=720]/best', '--merge-output-format', 'mp4');
    } else if (q === '480p') {
      args.push('-f', 'bestvideo[height<=480]+bestaudio/best[height<=480]/best', '--merge-output-format', 'mp4');
    } else if (q === '360p') {
      args.push('-f', 'bestvideo[height<=360]+bestaudio/best[height<=360]/best', '--merge-output-format', 'mp4');
    } else {
      // Best / Original available
      args.push('-f', 'bestvideo+bestaudio/best', '--merge-output-format', 'mp4');
    }

    args.push(job.url);

    const proc = spawn(config.ytdlpPath, args, { windowsHide: true });
    this.activeJobs.set(job.id, { proc, job });

    let finalFilePath: string | null = null;
    let lastError = '';

    proc.stdout.on('data', (data) => {
      const text = data.toString();
      this.parseProgressOutput(job.id, text, (filePath) => {
        if (filePath) finalFilePath = filePath;
      });
    });

    proc.stderr.on('data', (data) => {
      lastError += data.toString();
    });

    proc.on('close', async (code) => {
      this.activeJobs.delete(job.id);

      if (code === 0) {
        // Locate downloaded file on disk if not captured directly from logs
        if (!finalFilePath || !fs.existsSync(finalFilePath)) {
          finalFilePath = this.findRecentMatchingFile(safeTitle, targetFolder);
        }

        // Apply AI / Delogo watermark cleaner ONLY for Snapchat (which hardcodes watermarks into pixels)
        // TikTok, YouTube, Instagram, etc. CDN streams are already 100% clean without watermarks.
        if (job.remove_watermark && job.platform === 'Snapchat' && finalFilePath && fs.existsSync(finalFilePath)) {
          try {
            this.broadcast('job_progress', {
              id: job.id,
              progress: 96,
              speed: 'Cleaning Watermark...',
              eta: 'Finishing',
              downloaded_bytes: job.total_bytes || 0,
              total_bytes: job.total_bytes || 0
            });
            finalFilePath = await this.removeWatermarkWithFFmpeg(finalFilePath);
          } catch (delogoErr: any) {
            console.error('[Watermark Cleaner Error]', delogoErr.message);
          }
        }

        let fileSize = 0;
        if (finalFilePath && fs.existsSync(finalFilePath)) {
          try {
            const stat = fs.statSync(finalFilePath);
            fileSize = stat.size;
          } catch {
            // ignore
          }
        }

        const now = new Date().toISOString();
        db.updateJobStatus(job.id, 'completed', {
          file_path: finalFilePath,
          file_size: fileSize,
          completed_at: now,
          progress: 100
        });

        if (finalFilePath) {
          db.addHistory({
            id: randomUUID(),
            job_id: job.id,
            title: job.title,
            platform: job.platform,
            author: job.author,
            duration: job.duration,
            quality: job.requested_quality,
            file_path: finalFilePath,
            file_size: fileSize,
            downloaded_at: now
          });
        }

        this.broadcast('job_completed', {
          id: job.id,
          status: 'completed',
          file_path: finalFilePath,
          file_size: fileSize,
          completed_at: now
        });
      } else {
        // Job failed or cancelled
        const currentJob = db.getJob(job.id);
        if (currentJob?.status !== 'cancelled' && currentJob?.status !== 'paused') {
          const errClean = lastError.trim() || `Download process failed with exit code ${code}`;
          db.updateJobStatus(job.id, 'failed', { error_message: errClean });
          this.broadcast('job_failed', { id: job.id, status: 'failed', error: errClean });
        }
      }

      // Continue queue
      setImmediate(() => this.processNext());
    });

    proc.on('error', (err) => {
      this.activeJobs.delete(job.id);
      db.updateJobStatus(job.id, 'failed', { error_message: err.message });
      this.broadcast('job_failed', { id: job.id, status: 'failed', error: err.message });
      setImmediate(() => this.processNext());
    });
  }

  private parseProgressOutput(jobId: string, output: string, onFileFound: (filePath: string) => void) {
    // Check for Destination or Already downloaded file path
    // e.g., [download] Destination: downloads\video.mp4
    // e.g., [Merger] Merging formats into "downloads\video.mp4"
    const destMatch = output.match(/(?:Destination:\s+|Merging formats into\s+["']?|\[download\]\s+)(.+\.(?:mp4|mkv|webm|mp3|m4a|flv))/i);
    if (destMatch && destMatch[1]) {
      const extractedPath = destMatch[1].replace(/["']/g, '').trim();
      const resolved = path.isAbsolute(extractedPath) ? extractedPath : path.resolve(config.downloadDir, extractedPath);
      onFileFound(resolved);
    }

    // Parse progress percentage, speed, and ETA:
    // e.g., [download]  56.4% of ~  42.12MiB at  4.12MiB/s ETA 00:04
    const progressMatch = output.match(/\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?(\d+(?:\.\d+)?[KMGT]?i?B)\s+at\s+([^\s]+)\s+ETA\s+([^\s]+)/i);
    if (progressMatch) {
      const pct = parseFloat(progressMatch[1]);
      const totalStr = progressMatch[2];
      const speed = progressMatch[3];
      const eta = progressMatch[4];
      const totalBytes = this.parseSizeToBytes(totalStr);
      const downloadedBytes = Math.round((pct / 100) * totalBytes);

      db.updateJobProgress(jobId, pct, speed, eta, downloadedBytes, totalBytes);
      this.broadcast('job_progress', {
        id: jobId,
        progress: pct,
        speed,
        eta,
        downloaded_bytes: downloadedBytes,
        total_bytes: totalBytes
      });
    }
  }

  private parseSizeToBytes(sizeStr: string): number {
    const clean = sizeStr.trim().toUpperCase();
    const num = parseFloat(clean);
    if (isNaN(num)) return 0;

    if (clean.includes('GIB') || clean.includes('GB')) return Math.round(num * 1024 * 1024 * 1024);
    if (clean.includes('MIB') || clean.includes('MB')) return Math.round(num * 1024 * 1024);
    if (clean.includes('KIB') || clean.includes('KB')) return Math.round(num * 1024);
    return Math.round(num);
  }

  private async removeWatermarkWithFFmpeg(filePath: string): Promise<string> {
    if (!config.ffmpegPath || !fs.existsSync(config.ffmpegPath)) {
      return filePath;
    }

    const ext = path.extname(filePath);
    const cleanedPath = filePath.replace(new RegExp(`\\${ext}$`), `_cleaned${ext}`);

    return new Promise((resolve) => {
      // 1. Get dimensions
      const probeArgs = ['-i', filePath];
      const probeProc = spawn(config.ffmpegPath, probeArgs, { windowsHide: true });
      let stderrOut = '';

      probeProc.stderr.on('data', (d) => {
        stderrOut += d.toString();
      });

      probeProc.on('close', () => {
        let width = 540;
        let height = 960;
        const resMatch = stderrOut.match(/(\d{3,4})x(\d{3,4})/);
        if (resMatch) {
          width = parseInt(resMatch[1], 10);
          height = parseInt(resMatch[2], 10);
        }

        // Snapchat places a bouncing/shifting watermark:
        // 1. Top-left area: x ~ 3% to 38%, y ~ 5% to 21%
        // 2. Bottom-right area: x ~ 60% to 97%, y ~ 76% to 94%
        const xTop = Math.max(0, Math.round(width * 0.03));
        const yTop = Math.max(0, Math.round(height * 0.05));
        const wTop = Math.min(width - xTop, Math.round(width * 0.35));
        const hTop = Math.min(height - yTop, Math.round(height * 0.16));

        const xBot = Math.round(width * 0.60);
        const yBot = Math.round(height * 0.76);
        const wBot = Math.min(width - xBot, Math.round(width * 0.37));
        const hBot = Math.min(height - yBot, Math.round(height * 0.18));

        // Chain both delogo filters to eliminate watermark from both positions
        const filter = `delogo=x=${xTop}:y=${yTop}:w=${wTop}:h=${hTop}:show=0,delogo=x=${xBot}:y=${yBot}:w=${wBot}:h=${hBot}:show=0`;

        const ffmpegArgs = [
          '-i', filePath,
          '-vf', filter,
          '-c:v', 'libx264',
          '-crf', '20',
          '-preset', 'fast',
          '-c:a', 'copy',
          cleanedPath,
          '-y'
        ];

        const cleanProc = spawn(config.ffmpegPath, ffmpegArgs, { windowsHide: true });
        cleanProc.on('close', (cleanCode) => {
          if (cleanCode === 0 && fs.existsSync(cleanedPath)) {
            // Replace original with cleaned version or keep cleaned
            try {
              fs.unlinkSync(filePath);
              fs.renameSync(cleanedPath, filePath);
              resolve(filePath);
            } catch {
              resolve(cleanedPath);
            }
          } else {
            resolve(filePath); // fallback to original
          }
        });

        cleanProc.on('error', () => {
          resolve(filePath);
        });
      });

      probeProc.on('error', () => {
        resolve(filePath);
      });
    });
  }

  private findRecentMatchingFile(titlePrefix: string, searchDir: string = config.downloadDir): string | null {
    try {
      if (!fs.existsSync(searchDir)) return null;
      const files = fs.readdirSync(searchDir);
      const matches = files.filter((f) => {
        const lower = f.toLowerCase();
        if (lower.endsWith('.part') || lower.endsWith('.temp') || lower.endsWith('.ytdl')) {
          return false;
        }
        return f.includes(titlePrefix.slice(0, 15));
      });
      if (matches.length > 0) {
        // Return latest modified
        matches.sort((a, b) => {
          const statA = fs.statSync(path.join(searchDir, a));
          const statB = fs.statSync(path.join(searchDir, b));
          return statB.mtimeMs - statA.mtimeMs;
        });
        return path.join(searchDir, matches[0]);
      }
    } catch {
      // ignore
    }
    return null;
  }
}

export const downloadQueue = new DownloadQueueService();

