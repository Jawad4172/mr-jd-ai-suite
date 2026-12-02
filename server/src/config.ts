import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import dotenv from 'dotenv';

// Load .env if present
dotenv.config();

const ROOT_DIR = process.cwd();
// Save directly into the user's primary Windows Downloads folder
const USER_DOWNLOADS = path.resolve(os.homedir(), 'Downloads');
const DEFAULT_DOWNLOAD_DIR = fs.existsSync(USER_DOWNLOADS)
  ? USER_DOWNLOADS
  : path.resolve(ROOT_DIR, 'downloads');

// Find yt-dlp binary
const DEFAULT_YTDLP_PATHS = [
  process.env.YTDLP_PATH,
  path.resolve(ROOT_DIR, 'yt-dlp.exe'),
  path.resolve(ROOT_DIR, 'bin', 'yt-dlp.exe'),
  'C:\\Users\\Jawad\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\python\\Scripts\\yt-dlp.exe',
  'yt-dlp.exe',
  'yt-dlp'
].filter(Boolean) as string[];

let resolvedYtdlpPath = 'yt-dlp';
for (const p of DEFAULT_YTDLP_PATHS) {
  if (p && (fs.existsSync(p) || p === 'yt-dlp')) {
    resolvedYtdlpPath = p;
    break;
  }
}

// Find ffmpeg binary
const DEFAULT_FFMPEG_PATHS = [
  process.env.FFMPEG_PATH,
  path.resolve(ROOT_DIR, 'ffmpeg.exe'),
  path.resolve(ROOT_DIR, 'bin', 'ffmpeg.exe'),
  'C:\\Users\\Jawad\\universal-video-downloader\\ffmpeg.exe',
  'ffmpeg.exe',
  'ffmpeg'
].filter(Boolean) as string[];

let resolvedFfmpegPath = 'ffmpeg';
for (const p of DEFAULT_FFMPEG_PATHS) {
  if (p && (fs.existsSync(p) || p === 'ffmpeg')) {
    resolvedFfmpegPath = p;
    break;
  }
}

const resolvedNodePath = process.env.NODE_PATH || 'node';

export const config = {
  port: parseInt(process.env.PORT || '3001', 10),
  host: process.env.HOST || '0.0.0.0',
  downloadDir: process.env.DOWNLOAD_DIR ? path.resolve(process.env.DOWNLOAD_DIR) : DEFAULT_DOWNLOAD_DIR,
  dbPath: process.env.DATABASE_PATH ? path.resolve(process.env.DATABASE_PATH) : path.resolve(ROOT_DIR, 'downloader.sqlite'),
  ytdlpPath: resolvedYtdlpPath,
  ffmpegPath: resolvedFfmpegPath,
  nodePath: fs.existsSync(resolvedNodePath) ? resolvedNodePath : 'node',
  maxConcurrentDownloads: parseInt(process.env.MAX_CONCURRENT_DOWNLOADS || '3', 10),
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '60000', 10), // 1 min
  rateLimitMaxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '120', 10),
  cookiesFilePath: process.env.COOKIES_FILE_PATH || '',
  corsOrigin: process.env.CORS_ORIGIN || '*'
};

// Ensure download directory exists
if (!fs.existsSync(config.downloadDir)) {
  fs.mkdirSync(config.downloadDir, { recursive: true });
}

