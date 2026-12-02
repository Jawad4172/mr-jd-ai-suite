import { spawn } from 'node:child_process';
import { config } from '../config.js';
import { validateSafeUrl } from '../security.js';
import { detectPlatform, PlatformInfo } from './platformDetector.js';

export interface VideoFormatOption {
  formatId: string;
  qualityLabel: string; // e.g. "4K (2160p)", "1080p (Full HD)", "720p (HD)", "Audio (MP3)"
  resolution: string; // "3840x2160", "1920x1080", etc.
  fps?: number;
  filesize?: number; // approximate bytes
  ext: string; // "mp4", "m4a", etc.
  hasVideo: boolean;
  hasAudio: boolean;
  isOriginal?: boolean;
}

export interface VideoItemListing {
  id: string;
  url: string;
  title: string;
  author: string;
  duration: number; // in seconds
  durationFormatted: string;
  views: number;
  thumbnail: string;
  uploadDate: string;
  platform: PlatformInfo;
  formats: VideoFormatOption[];
  isAccessible: boolean;
  watermarkNote: string;
}

export interface InspectResult {
  isCollection: boolean;
  collectionTitle?: string;
  totalFound: number;
  items: VideoItemListing[];
}

function formatDuration(sec: number): string {
  if (!sec || isNaN(sec) || sec <= 0) return '00:00';
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = Math.floor(sec % 60);
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export async function inspectUrl(targetUrl: string): Promise<InspectResult> {
  const check = validateSafeUrl(targetUrl);
  if (!check.valid || !check.url) {
    throw new Error(check.error || 'Invalid URL supplied');
  }

  const cleanUrl = check.url.href;
  const platform = detectPlatform(cleanUrl);

  const args = [
    '--dump-single-json',
    '--no-warnings',
    '--no-check-certificates',
    '--flat-playlist' // fast playlist scanning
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

  args.push(cleanUrl);

  const rawJson = await runYtdlp(args);
  let parsed: any;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err: any) {
    throw new Error(`Failed to parse media metadata from extractor: ${err.message}`);
  }

  // Check if it is a playlist / channel listing
  if (parsed._type === 'playlist' || Array.isArray(parsed.entries)) {
    const rawEntries = parsed.entries || [];
    const items: VideoItemListing[] = rawEntries
      .filter((e: any) => e && (e.url || e.id))
      .slice(0, 500) // support bulk extraction of up to 500 videos from channel/playlist
      .map((e: any, index: number) => {
        let itemUrl = targetUrl;
        if (e.url) {
          if (e.url.startsWith('http')) {
            itemUrl = e.url;
          } else {
            try {
              itemUrl = new URL(e.url, `https://${platform.domain}`).href;
            } catch {
              itemUrl = e.url;
            }
          }
        } else if (e.id) {
          if (platform.domain.includes('youtube') || platform.domain.includes('youtu.be')) {
            itemUrl = `https://www.youtube.com/watch?v=${e.id}`;
          } else if (platform.domain.includes('tiktok')) {
            itemUrl = `https://www.tiktok.com/@${e.uploader_id || 'user'}/video/${e.id}`;
          } else {
            itemUrl = `https://${platform.domain}/${e.id}`;
          }
        }
        const dur = e.duration || 0;
        return {
          id: e.id || `item-${index}`,
          url: itemUrl,
          title: e.title || `Video ${index + 1}`,
          author: e.uploader || e.channel || parsed.title || 'Unknown Author',
          duration: dur,
          durationFormatted: formatDuration(dur),
          views: e.view_count || 0,
          thumbnail: e.thumbnail || (e.thumbnails && e.thumbnails[0]?.url) || '',
          uploadDate: e.upload_date || '',
          platform,
          formats: buildStandardQualityOptions(e.formats || []),
          isAccessible: true,
          watermarkNote: platform.watermarkPolicy
        };
      });

    return {
      isCollection: true,
      collectionTitle: parsed.title || `${platform.name} Collection`,
      totalFound: items.length,
      items
    };
  }

  // Single video representation
  const dur = parsed.duration || 0;
  const item: VideoItemListing = {
    id: parsed.id || 'single-video',
    url: targetUrl,
    title: parsed.title || 'Untitled Media',
    author: parsed.uploader || parsed.channel || parsed.creator || 'Unknown Author',
    duration: dur,
    durationFormatted: formatDuration(dur),
    views: parsed.view_count || 0,
    thumbnail: parsed.thumbnail || (parsed.thumbnails && parsed.thumbnails[parsed.thumbnails.length - 1]?.url) || '',
    uploadDate: parsed.upload_date || '',
    platform,
    formats: buildStandardQualityOptions(parsed.formats || []),
    isAccessible: true,
    watermarkNote: platform.watermarkPolicy
  };

  return {
    isCollection: false,
    totalFound: 1,
    items: [item]
  };
}

export function buildStandardQualityOptions(formats: any[]): VideoFormatOption[] {
  // If no format breakdown exists, provide standard preset options
  const presets: VideoFormatOption[] = [
    {
      formatId: 'best',
      qualityLabel: 'Original / Best Available',
      resolution: 'Original',
      ext: 'mp4',
      hasVideo: true,
      hasAudio: true,
      isOriginal: true
    },
    {
      formatId: '2160p',
      qualityLabel: '4K (2160p Ultra HD)',
      resolution: '3840x2160',
      ext: 'mp4',
      hasVideo: true,
      hasAudio: true
    },
    {
      formatId: '1440p',
      qualityLabel: '1440p (2K Quad HD)',
      resolution: '2560x1440',
      ext: 'mp4',
      hasVideo: true,
      hasAudio: true
    },
    {
      formatId: '1080p',
      qualityLabel: '1080p (Full HD)',
      resolution: '1920x1080',
      ext: 'mp4',
      hasVideo: true,
      hasAudio: true
    },
    {
      formatId: '720p',
      qualityLabel: '720p (HD Ready)',
      resolution: '1280x720',
      ext: 'mp4',
      hasVideo: true,
      hasAudio: true
    },
    {
      formatId: '480p',
      qualityLabel: '480p (Standard Definition)',
      resolution: '854x480',
      ext: 'mp4',
      hasVideo: true,
      hasAudio: true
    },
    {
      formatId: '360p',
      qualityLabel: '360p (Mobile / Data Saver)',
      resolution: '640x360',
      ext: 'mp4',
      hasVideo: true,
      hasAudio: true
    },
    {
      formatId: 'audio',
      qualityLabel: 'Audio Only (MP3 / High Bitrate)',
      resolution: 'Audio',
      ext: 'mp3',
      hasVideo: false,
      hasAudio: true
    }
  ];

  return presets;
}

function runYtdlp(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(config.ytdlpPath, args, {
      windowsHide: true
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    proc.on('close', (code: number | null) => {
      if (code === 0) {
        resolve(stdout);
      } else {
        const errDetails = stderr.trim() || `Extractor process exited with code ${code}`;
        reject(new Error(errDetails));
      }
    });

    proc.on('error', (err: Error) => {
      reject(new Error(`Failed to start yt-dlp binary at "${config.ytdlpPath}": ${err.message}`));
    });
  });
}
