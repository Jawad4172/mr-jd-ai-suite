export interface PlatformCapability {
  platform: string;
  id: string;
  status: 'operational' | 'limited' | 'setup-required';
  supportedUrls: string[];
  maxResolution: string;
  watermarkStatus: string;
  authRequired: string;
  limitations: string[];
  operationalNotes: string;
}

export const PLATFORM_CAPABILITIES: PlatformCapability[] = [
  {
    platform: 'YouTube',
    id: 'youtube',
    status: 'operational',
    supportedUrls: [
      'Single Video (watch?v=...)',
      'Shorts (youtube.com/shorts/...)',
      'Playlists (playlist?list=...)',
      'Channel Videos (@handle or /channel/...)'
    ],
    maxResolution: '4K (2160p) & 8K (4320p)',
    watermarkStatus: 'No watermarks. Pure original master streams.',
    authRequired: 'None for public videos. Cookies file required for Age-Restricted & Members-Only videos.',
    limitations: [
      'Widevine DRM-protected movies (paid YouTube Movies) are NOT bypassed.',
      'High-resolution (1080p+) DASH streams require FFmpeg for video+audio stream muxing.',
      'Rapid bulk requests may trigger temporary IP-based anti-bot challenges.'
    ],
    operationalNotes: 'Fully integrated with yt-dlp backend and local FFmpeg muxing engine.'
  },
  {
    platform: 'TikTok',
    id: 'tiktok',
    status: 'operational',
    supportedUrls: [
      'Single Video (tiktok.com/@user/video/...)',
      'Short URLs (vm.tiktok.com/...)',
      'Public User Profiles (tiktok.com/@username)'
    ],
    maxResolution: '1080p Full HD (60fps)',
    watermarkStatus: 'Watermark-free! Direct CDN URL extraction bypasses the floating TikTok logo.',
    authRequired: 'None for public content. Private accounts cannot be accessed.',
    limitations: [
      'Private account listings are protected and cannot be downloaded.',
      'Soundtrack licensing in certain regions may restrict audio tracks on specific videos.'
    ],
    operationalNotes: 'Extracts direct CDN media stream with original resolution and clean audio.'
  },
  {
    platform: 'Instagram',
    id: 'instagram',
    status: 'operational',
    supportedUrls: [
      'Reels (instagram.com/reel/...)',
      'Posts (instagram.com/p/...)',
      'IGTV (instagram.com/tv/...)',
      'Public Profiles (instagram.com/username/)'
    ],
    maxResolution: '1080p (Source CDN resolution)',
    watermarkStatus: 'Clean native MP4 file without overlay watermark.',
    authRequired: 'Public reels & posts require no login. Private profiles require exported session cookies.',
    limitations: [
      'Stories expire after 24 hours and require session authentication.',
      'Meta applies aggressive rate limiting on unauthenticated IP lookups.'
    ],
    operationalNotes: 'Pulls direct MP4 progressive stream from Instagram edge CDN.'
  },
  {
    platform: 'Facebook',
    id: 'facebook',
    status: 'operational',
    supportedUrls: [
      'Facebook Watch (fb.watch/...)',
      'Public Video URLs (facebook.com/.../videos/...)',
      'Reels (facebook.com/reel/...)'
    ],
    maxResolution: '1080p HD (depending on uploader source)',
    watermarkStatus: 'No watermark.',
    authRequired: 'Public videos work without authentication. Private group/friend-locked videos require session cookies.',
    limitations: [
      'Closed groups and friends-only posts cannot be accessed without session cookies.',
      'Some live streams cannot be downloaded until broadcasting finishes and the VOD is finalized.'
    ],
    operationalNotes: 'SD and HD progressive streams extracted directly.'
  },
  {
    platform: 'X / Twitter',
    id: 'twitter',
    status: 'operational',
    supportedUrls: [
      'Tweet with Video (twitter.com/.../status/...)',
      'X Video URLs (x.com/.../status/...)'
    ],
    maxResolution: '1080p HD',
    watermarkStatus: 'Original video format, no watermarks added.',
    authRequired: 'Public tweets require no login. Protected accounts require authorized cookies.',
    limitations: [
      'Protected (locked) tweets cannot be parsed without authorized login credentials.'
    ],
    operationalNotes: 'HLS stream playlist parsed and assembled with FFmpeg into clean MP4.'
  },
  {
    platform: 'Vimeo',
    id: 'vimeo',
    status: 'operational',
    supportedUrls: [
      'Public Video (vimeo.com/<id>)',
      'Channels & Showcase URLs'
    ],
    maxResolution: '4K (2160p) Original High Bitrate',
    watermarkStatus: 'Pristine original file, no watermark.',
    authRequired: 'None for public videos. Password-protected videos require embedding referrer or password parameter.',
    limitations: [
      'Domain-restricted videos require custom Referer header configuration.'
    ],
    operationalNotes: 'Direct progressive MP4 and adaptive HLS streams supported.'
  },
  {
    platform: 'Twitch',
    id: 'twitch',
    status: 'operational',
    supportedUrls: [
      'Twitch Clips (clips.twitch.tv/...)',
      'Past Broadcasts / VODs (twitch.tv/videos/...)'
    ],
    maxResolution: '1080p 60fps Source',
    watermarkStatus: 'Original broadcast stream, no watermarks.',
    authRequired: 'None for public VODs/Clips. Subscriber-only VODs require OAuth token or cookies.',
    limitations: [
      'Muted audio segments in VODs (due to copyright detection) cannot be restored.'
    ],
    operationalNotes: 'Clip downloads are instant; multi-hour VODs stream directly via HLS chunks.'
  },
  {
    platform: 'Generic / 1,000+ Other Sites',
    id: 'generic',
    status: 'operational',
    supportedUrls: [
      'Direct MP4, WebM, M3U8, MKV links',
      'Dailymotion, Reddit, Soundcloud, Bandcamp, Bilibili, and 1,000+ supported extractors'
    ],
    maxResolution: 'Up to source original maximum',
    watermarkStatus: 'Original server files.',
    authRequired: 'Varies by provider.',
    limitations: [
      'DRM Widevine, PlayReady, or FairPlay encrypted media is strictly prohibited and not bypassed.',
      'Geoblocked media requires a regional proxy configuration.'
    ],
    operationalNotes: 'Powered by yt-dlp core extractor engine with universal format extraction.'
  }
];

