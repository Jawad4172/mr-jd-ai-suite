import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import { Response, Request } from 'express';
import { config } from '../config.js';
import { db } from '../db.js';

export interface StorageStats {
  downloadDir: string;
  totalFiles: number;
  totalSizeBytes: number;
  totalSizeFormatted: string;
  maxConcurrentDownloads: number;
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

export function getStorageStats(): StorageStats {
  const dir = config.downloadDir;
  let totalFiles = 0;
  let totalSizeBytes = 0;

  try {
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir);
      for (const file of files) {
        const full = path.join(dir, file);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile()) {
            totalFiles++;
            totalSizeBytes += stat.size;
          }
        } catch {
          // ignore transient file lock
        }
      }
    }
  } catch {
    // ignore
  }

  return {
    downloadDir: dir,
    totalFiles,
    totalSizeBytes,
    totalSizeFormatted: formatBytes(totalSizeBytes),
    maxConcurrentDownloads: config.maxConcurrentDownloads
  };
}

/**
 * Streams a video file to an Express response with HTTP 206 Partial Content support,
 * allowing browser audio/video players to seek smoothly without downloading the whole file.
 */
export function streamVideoFile(filePath: string, req: Request, res: Response) {
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'File not found on disk.' });
    return;
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const range = req.headers.range;

  const ext = path.extname(filePath).toLowerCase();
  let contentType = 'video/mp4';
  if (ext === '.webm') contentType = 'video/webm';
  if (ext === '.mkv') contentType = 'video/x-matroska';
  if (ext === '.mp3') contentType = 'audio/mpeg';
  if (ext === '.m4a') contentType = 'audio/mp4';

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    const chunksize = end - start + 1;
    const file = fs.createReadStream(filePath, { start, end });
    const head = {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunksize,
      'Content-Type': contentType
    };
    res.writeHead(206, head);
    file.pipe(res);
  } else {
    const head = {
      'Content-Length': fileSize,
      'Content-Type': contentType
    };
    res.writeHead(200, head);
    fs.createReadStream(filePath).pipe(res);
  }
}

/**
 * Creates and streams a ZIP archive containing all requested file paths directly to the client.
 */
export function streamZipArchive(filePaths: string[], zipName: string, res: Response) {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

  const archive = archiver('zip', {
    zlib: { level: 5 } // balanced compression and speed for pre-compressed video files
  });

  archive.on('error', (err) => {
    if (!res.headersSent) {
      res.status(500).json({ error: `Archiving failed: ${err.message}` });
    }
  });

  archive.pipe(res);

  for (const f of filePaths) {
    if (fs.existsSync(f)) {
      archive.file(f, { name: path.basename(f) });
    }
  }

  archive.finalize();
}

