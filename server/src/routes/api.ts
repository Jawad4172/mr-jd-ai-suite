import { Router, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import { validateSafeUrl, sanitizeFilename } from '../security.js';
import { inspectUrl, InspectResult } from '../services/metadataService.js';
import { downloadQueue } from '../services/downloadQueue.js';
import { getStorageStats, streamVideoFile, streamZipArchive } from '../services/storageService.js';
import { PLATFORM_CAPABILITIES } from '../services/platformCapabilities.js';

export const apiRouter = Router();

/**
 * POST /api/inspect
 * Inspects a single URL or multiple URLs (for bulk input or channel/playlist listing)
 */
apiRouter.post('/inspect', async (req: Request, res: Response) => {
  try {
    const { url, urls } = req.body;

    const targetList: string[] = [];
    if (url && typeof url === 'string') {
      targetList.push(url.trim());
    }
    if (Array.isArray(urls)) {
      for (const u of urls) {
        if (typeof u === 'string' && u.trim().length > 0) {
          targetList.push(u.trim());
        }
      }
    }

    if (targetList.length === 0) {
      res.status(400).json({ error: 'Please provide at least one valid video, playlist, or channel URL.' });
      return;
    }

    // Inspect each target URL
    const results: InspectResult[] = [];
    const errors: Array<{ url: string; error: string }> = [];

    for (const itemUrl of targetList) {
      const check = validateSafeUrl(itemUrl);
      if (!check.valid) {
        errors.push({ url: itemUrl, error: check.error || 'Invalid URL' });
        continue;
      }

      try {
        const metadata = await inspectUrl(itemUrl);
        results.push(metadata);
      } catch (err: any) {
        errors.push({ url: itemUrl, error: err.message || 'Inspection failed' });
      }
    }

    res.json({
      success: results.length > 0,
      results,
      errors
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Internal inspection error' });
  }
});

/**
 * POST /api/jobs
 * Enqueue one or more videos to the download queue
 */
apiRouter.post('/jobs', async (req: Request, res: Response) => {
  try {
    const { items, quality, subfolder } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'An array of items to download is required.' });
      return;
    }

    const requestedQuality = quality || 'best';
    const queueItems = items.map((item: any) => ({
      url: item.url,
      title: item.title,
      author: item.author,
      thumbnail: item.thumbnail,
      duration: item.duration,
      quality: item.quality || requestedQuality,
      remove_watermark: item.remove_watermark ? 1 : 0,
      subfolder: item.subfolder || subfolder || ''
    }));

    const enqueued = await downloadQueue.enqueueBulk(queueItems);
    res.status(201).json({
      success: true,
      count: enqueued.length,
      jobs: enqueued
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to enqueue download jobs' });
  }
});

/**
 * GET /api/jobs
 * Returns all jobs in SQLite
 */
apiRouter.get('/jobs', (req: Request, res: Response) => {
  try {
    const jobs = db.listJobs();
    res.json({ jobs });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/jobs/:id/retry
 */
apiRouter.post('/jobs/:id/retry', (req: Request, res: Response) => {
  const { id } = req.params;
  const ok = downloadQueue.retry(id);
  if (!ok) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json({ success: true, message: 'Job re-queued for download.' });
});

/**
 * POST /api/jobs/:id/cancel
 */
apiRouter.post('/jobs/:id/cancel', (req: Request, res: Response) => {
  const { id } = req.params;
  const ok = downloadQueue.cancel(id);
  if (!ok) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json({ success: true, message: 'Job cancelled.' });
});

/**
 * POST /api/jobs/:id/pause
 */
apiRouter.post('/jobs/:id/pause', (req: Request, res: Response) => {
  const { id } = req.params;
  const ok = downloadQueue.pause(id);
  if (!ok) {
    res.status(404).json({ error: 'Job not found or not active' });
    return;
  }
  res.json({ success: true, message: 'Job paused.' });
});

/**
 * POST /api/jobs/:id/resume
 */
apiRouter.post('/jobs/:id/resume', (req: Request, res: Response) => {
  const { id } = req.params;
  const ok = downloadQueue.resume(id);
  if (!ok) {
    res.status(404).json({ error: 'Job not found or not paused' });
    return;
  }
  res.json({ success: true, message: 'Job resumed.' });
});

/**
 * POST /api/jobs/retry-all
 * Retries all failed jobs
 */
apiRouter.post('/jobs/retry-all', (req: Request, res: Response) => {
  const retried = downloadQueue.retryAllFailed();
  res.json({ success: true, count: retried, message: `Retrying ${retried} failed jobs.` });
});

/**
 * POST /api/jobs/resume-queue
 * Kicks off queue processing
 */
apiRouter.post('/jobs/resume-queue', (req: Request, res: Response) => {
  downloadQueue.processNext();
  res.json({ success: true, message: 'Queue processing started.' });
});

/**
 * DELETE /api/jobs/completed
 * Clears completed jobs from queue
 */
apiRouter.delete('/jobs/completed', (req: Request, res: Response) => {
  downloadQueue.clearCompleted();
  res.json({ success: true, message: 'Completed jobs removed from queue.' });
});

/**
 * DELETE /api/jobs
 * Clears all jobs from queue
 */
apiRouter.delete('/jobs', (req: Request, res: Response) => {
  downloadQueue.clearAll();
  res.json({ success: true, message: 'All jobs cleared from queue.' });
});

/**
 * GET /api/events
 * Server-Sent Events (SSE) stream for download updates
 */
apiRouter.get('/events', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // Send initial ping
  res.write(`event: ping\ndata: ${JSON.stringify({ time: Date.now() })}\n\n`);

  const unsubscribe = downloadQueue.subscribe((eventName, data) => {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  });

  const keepAliveInterval = setInterval(() => {
    res.write(`event: ping\ndata: ${JSON.stringify({ time: Date.now() })}\n\n`);
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAliveInterval);
    unsubscribe();
  });
});

/**
 * GET /api/history
 * List completed downloads history
 */
apiRouter.get('/history', (req: Request, res: Response) => {
  try {
    const history = db.listHistory();
    res.json({ history });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/history/:id
 */
apiRouter.delete('/history/:id', (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const deleteFile = req.query.deleteFile === 'true';

    const historyItems = db.listHistory();
    const target = historyItems.find((h) => h.id === id);

    if (target && deleteFile && target.file_path && fs.existsSync(target.file_path)) {
      try {
        fs.unlinkSync(target.file_path);
      } catch {
        // ignore
      }
    }

    db.deleteHistory(id);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/history
 * Clears all history
 */
apiRouter.delete('/history', (req: Request, res: Response) => {
  try {
    db.clearAllHistory();
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/download/:jobId
 * Prompts user's browser to download the finished file
 */
apiRouter.get('/download/:jobId', (req: Request, res: Response) => {
  const { jobId } = req.params;
  const job = db.getJob(jobId);

  if (!job || !job.file_path || !fs.existsSync(job.file_path)) {
    res.status(404).json({ error: 'File not found on server disk.' });
    return;
  }

  const filename = path.basename(job.file_path);
  res.download(job.file_path, filename);
});

/**
 * GET /api/preview/:jobId
 * Streams video for playback in UI modal
 */
apiRouter.get('/preview/:jobId', (req: Request, res: Response) => {
  const { jobId } = req.params;
  const job = db.getJob(jobId);

  if (!job || !job.file_path || !fs.existsSync(job.file_path)) {
    res.status(404).json({ error: 'File not found on server disk.' });
    return;
  }

  streamVideoFile(job.file_path, req, res);
});

/**
 * POST /api/export-zip
 * Creates a zip file of selected completed downloads
 */
apiRouter.post('/export-zip', (req: Request, res: Response) => {
  try {
    const { jobIds } = req.body;

    if (!Array.isArray(jobIds) || jobIds.length === 0) {
      res.status(400).json({ error: 'Please provide an array of jobIds to include in the ZIP.' });
      return;
    }

    const filesToZip: string[] = [];
    for (const id of jobIds) {
      const job = db.getJob(id);
      if (job && job.file_path && fs.existsSync(job.file_path)) {
        filesToZip.push(job.file_path);
      }
    }

    if (filesToZip.length === 0) {
      res.status(404).json({ error: 'None of the requested files were found on disk.' });
      return;
    }

    const zipName = `Universal_Videos_${Date.now()}.zip`;
    streamZipArchive(filesToZip, zipName, res);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/platforms
 * Platform capability & status matrix
 */
apiRouter.get('/platforms', (req: Request, res: Response) => {
  res.json({ platforms: PLATFORM_CAPABILITIES });
});

/**
 * GET /api/storage
 * Current storage stats
 */
apiRouter.get('/storage', (req: Request, res: Response) => {
  res.json(getStorageStats());
});

/**
 * GET /api/network-info
 * Returns the local network IP and URL for mobile devices to connect
 */
apiRouter.get('/network-info', (req: Request, res: Response) => {
  const interfaces = os.networkInterfaces();
  let localIp = '127.0.0.1';

  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        localIp = iface.address;
        break;
      }
    }
  }

  res.json({
    localIp,
    port: config.port,
    mobileUrl: `http://${localIp}:${config.port}`
  });
});

/**
 * POST /api/storage/open-folder
 * Opens the Windows Downloads directory or custom subfolder directly in File Explorer
 */
apiRouter.post('/storage/open-folder', (req: Request, res: Response) => {
  try {
    const { subfolder } = req.body || {};
    let dir = config.downloadDir;
    if (subfolder && typeof subfolder === 'string' && subfolder.trim()) {
      const candidate = path.join(config.downloadDir, sanitizeFilename(subfolder.trim()));
      if (fs.existsSync(candidate)) {
        dir = candidate;
      }
    }
    if (process.platform === 'win32') {
      import('node:child_process').then(({ exec }) => {
        exec(`explorer.exe "${dir}"`);
      });
    }
    res.json({ success: true, path: dir });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/settings & POST /api/settings
 */
apiRouter.get('/settings', (req: Request, res: Response) => {
  res.json({
    downloadDir: config.downloadDir,
    maxConcurrentDownloads: config.maxConcurrentDownloads,
    ytdlpVersion: '2026.10.26',
    ffmpegAvailable: !!config.ffmpegPath,
    cookiesConfigured: !!config.cookiesFilePath
  });
});

interface CachedMediaItem {
  fileId: string;
  filePath: string;
  filename: string;
  mimeType: string;
  createdAt: number;
}

const MOBILE_CACHE_DIR = path.join(os.tmpdir(), 'mrjd-mobile-cache');
const preparedCacheById = new Map<string, CachedMediaItem>();
const preparedCacheByKey = new Map<string, CachedMediaItem>();
const inFlightPrepares = new Map<string, Promise<CachedMediaItem>>();

// Strict concurrency limiter so bulk/channel requests never spawn 100+ yt-dlp processes
const MAX_PREPARE_WORKERS = 2;
let activePrepareWorkers = 0;
const prepareWaitQueue: Array<() => void> = [];

function acquirePrepareSlot(): Promise<void> {
  if (activePrepareWorkers < MAX_PREPARE_WORKERS) {
    activePrepareWorkers++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    prepareWaitQueue.push(() => {
      activePrepareWorkers++;
      resolve();
    });
  });
}

function releasePrepareSlot() {
  activePrepareWorkers = Math.max(0, activePrepareWorkers - 1);
  const next = prepareWaitQueue.shift();
  if (next) next();
}

function makeUniqueAsciiBase(rawTitle: string): string {
  const clean = String(rawTitle || 'MR_JD_Video')
    .replace(/\.(mp4|mp3|mkv|webm)$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50) || 'MR_JD_Video';
  const suffix = Date.now().toString().slice(-4);
  return sanitizeFilename(`${clean}_${suffix}`, 'MR_JD_Video');
}

function buildYtdlpFormatArgs(quality: string): { isAudio: boolean; args: string[] } {
  const q = (quality || 'best').toLowerCase();
  if (q === 'mp3' || q === 'audio') {
    return { isAudio: true, args: ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3'] };
  }
  const heightMatch = q.match(/(\d{3,4})p/) || (q === '4k' ? ['2160'] : q === '2k' ? ['1440'] : null);
  const height = heightMatch ? (heightMatch[1] || heightMatch[0]) : null;
  const sortArg = height ? `vcodec:h264,res:${height},acodec:m4a` : 'vcodec:h264,acodec:m4a';
  const fmt = height
    ? `bv*[vcodec^=avc][height<=${height}]+ba[acodec^=mp4a]/b[vcodec^=avc][height<=${height}]/bv*[height<=${height}]+ba/b[height<=${height}]/bv*+ba/b`
    : 'bv*[vcodec^=avc]+ba[acodec^=mp4a]/b[vcodec^=avc]/bv*+ba/b';
  return { isAudio: false, args: ['-S', sortArg, '-f', fmt, '--merge-output-format', 'mp4'] };
}

function runProcessCapture(bin: string, args: string[], timeoutMs = 120_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error(`${path.basename(bin)} timed out.`));
    }, timeoutMs);

    proc.stdout.on('data', (c: Buffer) => { stdout += c.toString(); });
    proc.stderr.on('data', (c: Buffer) => { stderr += c.toString(); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function runYtdlpCapture(args: string[], timeoutMs = 120_000): Promise<string> {
  const res = await runProcessCapture(config.ytdlpPath, args, timeoutMs);
  if (res.code === 0) return res.stdout;
  throw new Error(res.stderr.trim() || `yt-dlp exited with code ${res.code}`);
}

async function ensurePlayableMp4(inputPath: string): Promise<string> {
  const ffmpegBin = config.ffmpegPath || 'ffmpeg';
  const probe = await runProcessCapture(ffmpegBin, ['-i', inputPath], 15_000);
  const info = probe.stderr || probe.stdout || '';

  const videoMatch = info.match(/Stream #0:\d+.*?: Video: ([a-zA-Z0-9_]+)/);
  if (!videoMatch) {
    throw new Error('Downloaded stream has no video track (audio-only).');
  }

  const vcodec = videoMatch[1].toLowerCase();
  const audioMatch = info.match(/Stream #0:\d+.*?: Audio: ([a-zA-Z0-9_]+)/);
  const acodec = audioMatch ? audioMatch[1].toLowerCase() : '';

  // Already H.264 + AAC (or no audio): ready for every mobile Gallery & browser
  if (vcodec === 'h264' && (!acodec || acodec === 'aac')) {
    return inputPath;
  }

  // Transcode VP9/AV1/HEVC or Opus into universal H.264 + AAC MP4
  const fixedPath = inputPath.replace(/\.[^.]+$/, '_h264.mp4');
  const vArgs = vcodec === 'h264' ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p'];
  const aArgs = !acodec || acodec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '128k'];
  const conv = await runProcessCapture(ffmpegBin, ['-y', '-i', inputPath, ...vArgs, ...aArgs, '-movflags', '+faststart', fixedPath], 120_000);
  if (conv.code === 0 && fs.existsSync(fixedPath) && fs.statSync(fixedPath).size > 0) {
    try { fs.unlinkSync(inputPath); } catch { /* ignore */ }
    return fixedPath;
  }
  return inputPath;
}

async function downloadInstagramEmbedFallback(targetUrl: string, outPath: string): Promise<boolean> {
  const m = targetUrl.match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
  if (!m) return false;
  const embedUrl = `https://www.instagram.com/p/${m[1]}/embed/captioned/`;
  const resp = await fetch(embedUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36' }
  });
  if (!resp.ok) return false;
  const html = await resp.text();
  const vidMatch =
    html.match(/"video_url":"(https:[^"]+)"/) ||
    html.match(/"video_url\\":\\"(https:[^"\\]+)/) ||
    html.match(/(https:\\\/\\\/[^"'\s<>]+\.mp4[^"'\s<>]*)/);
  if (!vidMatch) return false;
  const rawVideoUrl = vidMatch[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
  const vResp = await fetch(rawVideoUrl);
  if (!vResp.ok) return false;
  const buf = Buffer.from(await vResp.arrayBuffer());
  if (buf.length < 10_000) return false;
  fs.writeFileSync(outPath, buf);
  return true;
}

async function prepareMediaFile(targetUrl: string, quality: string, rawTitle: string): Promise<CachedMediaItem> {
  const cacheKey = `${targetUrl}::${quality.toLowerCase()}`;
  const existing = preparedCacheByKey.get(cacheKey);
  if (existing && fs.existsSync(existing.filePath)) {
    return existing;
  }

  const inflight = inFlightPrepares.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const workPromise = (async () => {
    await acquirePrepareSlot();
    try {
      fs.mkdirSync(MOBILE_CACHE_DIR, { recursive: true });
      const { isAudio, args: fmtArgs } = buildYtdlpFormatArgs(quality);
      const ext = isAudio ? 'mp3' : 'mp4';
      const safeBase = makeUniqueAsciiBase(rawTitle);
      const fileId = randomUUID();
      const outTemplate = path.join(MOBILE_CACHE_DIR, `${fileId}.%(ext)s`);

      const args = [
        '--no-playlist',
        '--no-warnings',
        '--no-check-certificates',
        '--no-part',
        ...fmtArgs,
        '-o', outTemplate
      ];
      if (config.ffmpegPath) args.push('--ffmpeg-location', config.ffmpegPath);
      if (config.nodePath) args.push('--js-runtimes', `node:${config.nodePath}`);
      if (config.cookiesFilePath) args.push('--cookies', config.cookiesFilePath);
      args.push(targetUrl);

      let finalPath = '';
      try {
        await runYtdlpCapture(args);
        const createdFiles = fs.readdirSync(MOBILE_CACHE_DIR).filter((f) => f.startsWith(fileId) && !f.endsWith('.part'));
        if (createdFiles.length > 0) {
          finalPath = path.join(MOBILE_CACHE_DIR, createdFiles[0]);
        }
      } catch (ytErr) {
        if (!isAudio && /instagram\.com/i.test(targetUrl)) {
          const igOut = path.join(MOBILE_CACHE_DIR, `${fileId}.mp4`);
          const ok = await downloadInstagramEmbedFallback(targetUrl, igOut);
          if (ok) finalPath = igOut;
        }
        if (!finalPath) throw ytErr;
      }

      if (!finalPath) {
        throw new Error('Media extraction produced no output file.');
      }

      if (!isAudio) {
        finalPath = await ensurePlayableMp4(finalPath);
      }
      const finalExt = path.extname(finalPath).replace(/^\./, '').toLowerCase() || ext;
      const mimeType = finalExt === 'mp3' ? 'audio/mpeg' : 'video/mp4';
      const item: CachedMediaItem = {
        fileId,
        filePath: finalPath,
        filename: `${safeBase}.${finalExt}`,
        mimeType,
        createdAt: Date.now()
      };

      preparedCacheById.set(fileId, item);
      preparedCacheByKey.set(cacheKey, item);

      setTimeout(() => {
        preparedCacheById.delete(fileId);
        preparedCacheByKey.delete(cacheKey);
        try { if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath); } catch { /* ignore */ }
      }, 15 * 60_000);

      return item;
    } finally {
      releasePrepareSlot();
      inFlightPrepares.delete(cacheKey);
    }
  })();

  inFlightPrepares.set(cacheKey, workPromise);
  return workPromise;
}

/**
 * POST /api/prepare-download
 * Queues & downloads media cleanly on server (max 2 concurrent yt-dlp workers),
 * returning an instant cached file URL for Android DownloadManager.
 */
apiRouter.post('/prepare-download', async (req: Request, res: Response) => {
  try {
    const { url, quality = '1080p', title = 'MR_JD_Video' } = req.body || {};
    const check = validateSafeUrl(String(url || ''));
    if (!check.valid || !check.url) {
      res.status(400).json({ success: false, error: check.error || 'Invalid URL' });
      return;
    }

    const item = await prepareMediaFile(check.url.href, String(quality), String(title));
    const stat = fs.statSync(item.filePath);
    res.json({
      success: true,
      fileId: item.fileId,
      filename: item.filename,
      size: stat.size,
      downloadPath: `/api/cached-file/${item.fileId}`
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Prepare download failed' });
  }
});

/**
 * GET /api/cached-file/:fileId
 * Immediately serves a prepared MP4/MP3 with exact Content-Length for Android DownloadManager
 */
apiRouter.get('/cached-file/:fileId', (req: Request, res: Response) => {
  const { fileId } = req.params;
  const item = preparedCacheById.get(fileId);
  if (!item || !fs.existsSync(item.filePath)) {
    res.status(404).json({ error: 'Prepared file not found or expired.' });
    return;
  }

  res.setHeader('Content-Type', item.mimeType);
  res.download(item.filePath, item.filename);
});

/**
 * POST /api/resolve
 * Extracts single video metadata & direct download info for mobile clients
 */
apiRouter.post('/resolve', async (req: Request, res: Response) => {
  try {
    const { url, quality = 'best' } = req.body || {};
    const check = validateSafeUrl(url);
    if (!check.valid || !check.url) {
      res.status(400).json({ success: false, error: check.error || 'Invalid URL' });
      return;
    }

    const args = ['--dump-single-json', '--no-playlist', '--no-warnings', '--no-check-certificates'];
    if (config.ffmpegPath) args.push('--ffmpeg-location', config.ffmpegPath);
    if (config.nodePath) args.push('--js-runtimes', `node:${config.nodePath}`);
    if (config.cookiesFilePath) args.push('--cookies', config.cookiesFilePath);
    args.push(check.url.href);

    const raw = await runYtdlpCapture(args);
    const meta = JSON.parse(raw);

    const isAudio = /^(mp3|audio)$/i.test(String(quality));
    const asciiTitle = String(meta.title || 'MR_JD_Video').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'MR_JD_Video';
    const title = sanitizeFilename(asciiTitle, 'MR_JD_Video');
    const ext = isAudio ? 'mp3' : 'mp4';

    res.json({
      success: true,
      title: meta.title || title,
      filename: `${title}.${ext}`,
      thumbnail: meta.thumbnail || '',
      duration: meta.duration || 0,
      streamPath: `/api/stream-download?url=${encodeURIComponent(check.url.href)}&quality=${encodeURIComponent(String(quality))}&title=${encodeURIComponent(title)}`
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Resolve failed' });
  }
});

/**
 * GET /api/stream-download
 * Backward-compatible queued download stream
 */
apiRouter.get('/stream-download', async (req: Request, res: Response) => {
  const rawUrl = String(req.query.url || '');
  const quality = String(req.query.quality || 'best');
  const rawTitle = String(req.query.title || 'MR_JD_Video');

  const check = validateSafeUrl(rawUrl);
  if (!check.valid || !check.url) {
    res.status(400).json({ error: check.error || 'Invalid URL' });
    return;
  }

  try {
    const item = await prepareMediaFile(check.url.href, quality, rawTitle);
    const stat = fs.statSync(item.filePath);
    res.setHeader('Content-Type', item.mimeType);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', `attachment; filename="${item.filename}"`);
    fs.createReadStream(item.filePath).pipe(res);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Download stream failed' });
  }
});

