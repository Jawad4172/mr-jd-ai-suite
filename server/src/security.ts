import { URL } from 'node:url';
import path from 'node:path';

// Private/reserved IP patterns to prevent SSRF
const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /^127\.\d+\.\d+\.\d+$/,
  /^10\.\d+\.\d+\.\d+$/,
  /^192\.168\.\d+\.\d+$/,
  /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/,
  /^169\.254\.\d+\.\d+$/,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /^fd[0-9a-f]{2}:/i,
  /^fe80:/i
];

/**
 * Validates a user-supplied URL to ensure it uses HTTP/HTTPS and does not target
 * internal networks or loopback addresses (SSRF mitigation).
 */
export function validateSafeUrl(rawUrl: string): { valid: boolean; error?: string; url?: URL } {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, error: 'URL must be a non-empty string.' };
  }

  // Extract clean URL if user accidentally included trailing text or comments
  const urlMatch = rawUrl.match(/https?:\/\/[^\s"'<>\u0600-\u06FF]+/i);
  const trimmed = (urlMatch ? urlMatch[0] : rawUrl.trim()).trim();

  if (trimmed.length > 2048) {
    return { valid: false, error: 'URL exceeds maximum permitted length of 2048 characters.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Malformed URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: `Protocol "${parsed.protocol}" is not supported. Use http or https.` };
  }

  const hostname = parsed.hostname.toLowerCase();
  for (const pattern of PRIVATE_IP_PATTERNS) {
    if (pattern.test(hostname)) {
      return { valid: false, error: 'Access to local or private IP addresses is blocked for security.' };
    }
  }

  return { valid: true, url: parsed };
}

/**
 * Sanitizes a filename so that it contains only safe alphanumeric/punctuation characters
 * and cannot cause directory traversal or OS filename collisions.
 */
export function sanitizeFilename(name: string, fallback = 'video'): string {
  if (!name || typeof name !== 'string') return fallback;

  // Replace invalid Windows/Linux filename characters: <>:"/\|?*
  let clean = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
  // Strip relative directory traversal elements
  clean = clean.replace(/\.{2,}/g, '.');
  clean = clean.trim();

  // Enforce max length of 70 characters to guarantee Windows MAX_PATH (260 chars) compliance
  if (clean.length > 70) {
    clean = clean.slice(0, 70).trim();
  }

  return clean || fallback;
}

