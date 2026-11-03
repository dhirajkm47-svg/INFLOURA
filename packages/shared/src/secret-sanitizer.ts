/**
 * INFLOURA — Secret Redaction & Log Hygiene Sanitizer
 * Recursively redacts API keys, bearer tokens, passwords, cookies, and sensitive credentials
 * from strings, objects, arrays, nested tool results, telemetry, and evaluation reports.
 */

const SECRET_PATTERNS: Array<{ name: string; pattern: RegExp; replacement: string }> = [
  // Authorization Headers & Bearer Tokens
  {
    name: 'Bearer Token',
    pattern: /\bbearer\s+(?!\s*\[REDACTED_)[a-zA-Z0-9_\-\.]{8,}/gi,
    replacement: 'Bearer [REDACTED_BEARER_TOKEN]',
  },
  {
    name: 'Generic Auth Header',
    pattern: /\bauthorization\s*:\s*(?!\s*\[REDACTED_)[^\r\n,;"\\]+/gi,
    replacement: 'Authorization: [REDACTED_AUTH_HEADER]',
  },
  // API Keys
  {
    name: 'Tavily / OpenAI / Generic API Key (tvly-, sk-, key-)',
    pattern: /\b(tvly-[a-zA-Z0-9_-]{16,}|sk-[a-zA-Z0-9_-]{16,}|key-[a-zA-Z0-9_-]{16,})\b/gi,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    name: 'Key/Secret Key-Value Pairs',
    pattern: /(["'\\]*(?:api[_-]?key|secret|apiKey|serviceKey|service_key|access_token|accessToken|client_secret)["'\\]*\s*[:=]\s*["'\\]*)(?!\s*\[REDACTED_)([^"'\r\n\\]{4,})(["'\\]*)/gi,
    replacement: '$1[REDACTED_CREDENTIAL]$3',
  },
  // Passwords
  {
    name: 'Password Key-Value Pairs',
    pattern: /(["'\\]*password["'\\]*\s*[:=]\s*["'\\]*)(?!\s*\[REDACTED_)([^"'\r\n\\]+)(["'\\]*)/gi,
    replacement: '$1[REDACTED_PASSWORD]$3',
  },
  // Cookies
  {
    name: 'Cookie Header',
    pattern: /(["'\\]*cookie["'\\]*\s*[:=]\s*["'\\]*)(?!\s*\[REDACTED_)([^"'\r\n\\]+)(["'\\]*)/gi,
    replacement: '$1[REDACTED_COOKIE]$3',
  },
  // Database connection URLs with passwords
  {
    name: 'Database URL with Password',
    pattern: /(postgres(?:ql)?|mysql|sqlite|mongodb(?:\+srv)?):\/\/([^:]+):(?!\s*\[REDACTED_)([^@]+)@/gi,
    replacement: '$1://$2:[REDACTED_DB_PASSWORD]@',
  },
];

export interface SecretScanResult {
  hasSecrets: boolean;
  detectedCount: number;
  detectedTypes: string[];
}

export class SecretSanitizer {
  /**
   * Scans a string to determine if secrets are present without exposing them.
   */
  public static scan(input: string): SecretScanResult {
    const detectedTypes: string[] = [];
    let detectedCount = 0;

    for (const rule of SECRET_PATTERNS) {
      const matches = input.match(rule.pattern);
      if (matches && matches.length > 0) {
        detectedTypes.push(rule.name);
        detectedCount += matches.length;
      }
    }

    return {
      hasSecrets: detectedCount > 0,
      detectedCount,
      detectedTypes: Array.from(new Set(detectedTypes)),
    };
  }

  /**
   * Sanitizes a string by applying all redaction patterns.
   */
  public static sanitizeString(input: string): string {
    let sanitized = input;
    for (const rule of SECRET_PATTERNS) {
      sanitized = sanitized.replace(rule.pattern, rule.replacement);
    }
    return sanitized;
  }

  /**
   * Recursively traverses and sanitizes any value (object, array, primitive, nested structures).
   */
  public static sanitize<T = unknown>(input: T): T {
    if (input === null || input === undefined) {
      return input;
    }

    if (typeof input === 'string') {
      return this.sanitizeString(input) as unknown as T;
    }

    if (typeof input === 'number' || typeof input === 'boolean') {
      return input;
    }

    if (Array.isArray(input)) {
      return input.map((item) => this.sanitize(item)) as unknown as T;
    }

    if (typeof input === 'object') {
      const output: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
        // Redact key immediately if key name indicates raw secret
        const lowerKey = key.toLowerCase();
        if (
          lowerKey.includes('password') ||
          lowerKey === 'authorization' ||
          lowerKey.includes('secret') ||
          lowerKey.includes('cookie') ||
          lowerKey === 'apikey' ||
          lowerKey === 'api_key' ||
          lowerKey === 'token' ||
          lowerKey === 'bearer'
        ) {
          if (typeof value === 'string') {
            output[key] = '[REDACTED_CREDENTIAL]';
          } else {
            output[key] = this.sanitize(value);
          }
        } else {
          output[key] = this.sanitize(value);
        }
      }
      return output as T;
    }

    return input;
  }
}
