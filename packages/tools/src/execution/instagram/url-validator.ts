/**
 * INFLOURA — Media URL Validator & SSRF Defense (Step 28)
 */

export const DEFAULT_ALLOWED_MEDIA_DOMAINS = [
  'assets.infloura.com',
  'cdn.infloura.com',
  'res.cloudinary.com',
  'scontent.cdninstagram.com',
  'fbcdn.net',
  'images.unsplash.com',
  'storage.googleapis.com',
  's3.amazonaws.com',
];

const PRIVATE_IP_PATTERNS = [
  /^127\./,                         // Loopback (127.0.0.0/8)
  /^0\./,                           // Zero address (0.0.0.0/8)
  /^10\./,                          // RFC 1918 Class A (10.0.0.0/8)
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./, // RFC 1918 Class B (172.16.0.0/12)
  /^192\.168\./,                    // RFC 1918 Class C (192.168.0.0/16)
  /^169\.254\./,                    // Link-local / Cloud Metadata (169.254.0.0/16)
  /^192\.0\.2\./,                   // TEST-NET-1 (192.0.2.0/24)
  /^198\.51\.100\./,                // TEST-NET-2 (198.51.100.0/24)
  /^203\.0\.113\./,                 // TEST-NET-3 (203.0.113.0/24)
  /^224\./,                         // Multicast (224.0.0.0/4)
  /^240\./,                         // Reserved (240.0.0.0/4)
];

/**
 * Validates a media URL to strictly prevent SSRF attacks, internal resource leakage,
 * and untrusted origin injection.
 */
export function validateMediaUrl(
  urlString: string,
  allowedDomains: string[] = DEFAULT_ALLOWED_MEDIA_DOMAINS
): { isValid: boolean; error?: string } {
  if (!urlString || typeof urlString !== 'string') {
    return { isValid: false, error: 'Media URL is missing or empty.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(urlString.trim());
  } catch {
    return { isValid: false, error: `Invalid URL format: "${urlString}".` };
  }

  // 1. Protocol check
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      isValid: false,
      error: `Disallowed URL protocol: "${parsed.protocol}". Only HTTP and HTTPS are permitted.`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();

  // 2. Reject localhost & loopback names
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]' ||
    hostname === '0.0.0.0'
  ) {
    return {
      isValid: false,
      error: `SSRF Violation: Localhost or loopback host "${hostname}" is prohibited.`,
    };
  }

  // 3. IP Address range checks
  for (const pattern of PRIVATE_IP_PATTERNS) {
    if (pattern.test(hostname)) {
      return {
        isValid: false,
        error: `SSRF Violation: Private, link-local, or metadata IP "${hostname}" is prohibited.`,
      };
    }
  }

  // 4. Reject IPv6 private / link-local addresses
  if (
    hostname.startsWith('fc') ||
    hostname.startsWith('fd') ||
    hostname.startsWith('fe8') ||
    hostname.startsWith('fe9') ||
    hostname.startsWith('fea') ||
    hostname.startsWith('feb')
  ) {
    return {
      isValid: false,
      error: `SSRF Violation: Private IPv6 address "${hostname}" is prohibited.`,
    };
  }

  // 5. Allowed Domains check (if configured)
  if (allowedDomains && allowedDomains.length > 0) {
    const isDomainAllowed = allowedDomains.some((d) => {
      const allowed = d.toLowerCase().trim();
      return hostname === allowed || hostname.endsWith(`.${allowed}`);
    });

    if (!isDomainAllowed) {
      return {
        isValid: false,
        error: `Host "${hostname}" is not in the trusted media storage allowlist (${allowedDomains.join(', ')}).`,
      };
    }
  }

  return { isValid: true };
}
