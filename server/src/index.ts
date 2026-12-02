import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { apiRouter } from './routes/api.js';
import { downloadQueue } from './services/downloadQueue.js';

const app = express();

// Secure Rate Limiter
const apiLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: Math.max(config.rateLimitMaxRequests, 600),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many requests from this IP address. Please slow down and try again shortly.'
  }
});

// Middlewares
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});
app.use(cors({ origin: config.corsOrigin }));
app.use(express.json({ limit: '2mb' }));
app.use('/api', apiLimiter);

// API Routes
app.use('/api', apiRouter);
app.use('/apk', express.static(path.resolve(process.cwd(), 'downloads')));

const WEB_APP_DIR = path.resolve(process.cwd(), 'public-web');
if (fs.existsSync(WEB_APP_DIR)) {
  app.use('/web', express.static(WEB_APP_DIR));
  app.use('/mobile', express.static(WEB_APP_DIR));
}

// Serve Client Static Build if present
const CLIENT_DIST = path.resolve(process.cwd(), 'client', 'dist');
if (fs.existsSync(CLIENT_DIST)) {
  app.get('/', (req: Request, res: Response, next: NextFunction) => {
    const host = String(req.headers.host || '');
    const ua = String(req.headers['user-agent'] || '');
    const isTunnelOrMobile =
      host.includes('trycloudflare.com') ||
      host.includes('hf.space') ||
      host.includes('onrender.com') ||
      /Android|iPhone|iPad|Mobile/i.test(ua);
    if (isTunnelOrMobile && fs.existsSync(path.join(WEB_APP_DIR, 'index.html'))) {
      res.sendFile(path.join(WEB_APP_DIR, 'index.html'));
      return;
    }
    next();
  });
  app.use('/studio', express.static(CLIENT_DIST));
  app.use(express.static(CLIENT_DIST));
  app.get('*', (req: Request, res: Response) => {
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
} else {
  app.get('/', (req: Request, res: Response) => {
    res.send(`
      <!DOCTYPE html>
      <html>
        <head><title>Universal Video Downloader API</title></head>
        <body style="font-family: sans-serif; padding: 2rem; background: #0f172a; color: #f8fafc;">
          <h1>Universal Video Downloader Backend API</h1>
          <p>Status: <strong>Running</strong></p>
          <p>Vite dev server runs at <a href="http://localhost:5173" style="color: #38bdf8;">http://localhost:5173</a>.</p>
        </body>
      </html>
    `);
  });
}

// Global Error Handler
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  console.error('[Server Error]', err);
  res.status(500).json({ error: err.message || 'An unexpected server error occurred.' });
});

// Start Server
app.listen(config.port, config.host, () => {
  console.log(`[Universal Video Downloader] Server running on http://${config.host}:${config.port}`);
  console.log(`[Storage] Destination folder: ${config.downloadDir}`);
  console.log(`[Media Engine] yt-dlp: ${config.ytdlpPath}`);
  console.log(`[Media Engine] FFmpeg: ${config.ffmpegPath || 'Not configured (using progressive fallback)'}`);
  
  // Auto-resume and process any queued jobs
  setImmediate(() => {
    downloadQueue.processNext();
  });
});

