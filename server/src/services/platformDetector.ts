export interface PlatformInfo {
  name: string;
  id: 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'twitter' | 'vimeo' | 'dailymotion' | 'twitch' | 'reddit' | 'generic';
  icon: string;
  color: string;
  domain: string;
  requiresCookiesForPrivate: boolean;
  watermarkPolicy: string;
}

export function detectPlatform(urlStr: string): PlatformInfo {
  try {
    const url = new URL(urlStr);
    const host = url.hostname.toLowerCase();

    if (host.includes('youtube.com') || host.includes('youtu.be')) {
      return {
        name: 'YouTube',
        id: 'youtube',
        icon: 'Youtube',
        color: '#FF0000',
        domain: 'youtube.com',
        requiresCookiesForPrivate: true,
        watermarkPolicy: 'Clean streams up to 4K/8K available directly without watermarks.'
      };
    }
    if (host.includes('tiktok.com')) {
      return {
        name: 'TikTok',
        id: 'tiktok',
        icon: 'Video',
        color: '#00F2FE',
        domain: 'tiktok.com',
        requiresCookiesForPrivate: true,
        watermarkPolicy: 'Direct CDN extraction fetches high-definition original video without watermark.'
      };
    }
    if (host.includes('instagram.com')) {
      return {
        name: 'Instagram',
        id: 'instagram',
        icon: 'Instagram',
        color: '#E1306C',
        domain: 'instagram.com',
        requiresCookiesForPrivate: true,
        watermarkPolicy: 'Original resolution MP4 source without watermarks for public Reels & Posts.'
      };
    }
    if (host.includes('facebook.com') || host.includes('fb.watch') || host.includes('fb.com')) {
      return {
        name: 'Facebook',
        id: 'facebook',
        icon: 'Facebook',
        color: '#1877F2',
        domain: 'facebook.com',
        requiresCookiesForPrivate: true,
        watermarkPolicy: 'Public standard and HD video streams without platform watermarks.'
      };
    }
    if (host.includes('twitter.com') || host.includes('x.com')) {
      return {
        name: 'X (Twitter)',
        id: 'twitter',
        icon: 'Twitter',
        color: '#1DA1F2',
        domain: 'x.com',
        requiresCookiesForPrivate: false,
        watermarkPolicy: 'Original HLS/MP4 streams directly preserved.'
      };
    }
    if (host.includes('vimeo.com')) {
      return {
        name: 'Vimeo',
        id: 'vimeo',
        icon: 'Film',
        color: '#1AB7EA',
        domain: 'vimeo.com',
        requiresCookiesForPrivate: true,
        watermarkPolicy: 'High bitrate original MP4 master streams available.'
      };
    }
    if (host.includes('dailymotion.com') || host.includes('dai.ly')) {
      return {
        name: 'Dailymotion',
        id: 'dailymotion',
        icon: 'Tv',
        color: '#0066DC',
        domain: 'dailymotion.com',
        requiresCookiesForPrivate: false,
        watermarkPolicy: 'Standard HLS/MP4 without extra watermarks.'
      };
    }
    if (host.includes('twitch.tv')) {
      return {
        name: 'Twitch',
        id: 'twitch',
        icon: 'Tv',
        color: '#9146FF',
        domain: 'twitch.tv',
        requiresCookiesForPrivate: false,
        watermarkPolicy: 'Direct VOD & Clip stream without watermarks.'
      };
    }
    if (host.includes('reddit.com') || host.includes('v.redd.it')) {
      return {
        name: 'Reddit',
        id: 'reddit',
        icon: 'Share2',
        color: '#FF4500',
        domain: 'reddit.com',
        requiresCookiesForPrivate: false,
        watermarkPolicy: 'Clean MP4 DASH muxed streams.'
      };
    }
  } catch {
    // Malformed url fallback
  }

  return {
    name: 'Generic Web Platform',
    id: 'generic',
    icon: 'Globe',
    color: '#6366F1',
    domain: 'generic',
    requiresCookiesForPrivate: false,
    watermarkPolicy: 'Source video format extracted directly from host server.'
  };
}

