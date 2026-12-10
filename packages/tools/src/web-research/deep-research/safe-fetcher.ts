/**
 * INFLOURA — SafePageFetcher Transport & Security Engine (Step 71 Unit 2)
 *
 * Implements the hardened HTTP/HTTPS client protecting against SSRF, DNS rebinding,
 * pre-TLS SNI leakage, credential leakage, decompression bombs, and redirect loops.
 *
 * Reference: Step 71 Repository Reuse Integration Plan Revision 1.4.0
 * Reference: Step 71 SafePageFetcher Architecture Plan Revision 2.13.0
 */

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';
import zlib from 'node:zlib';
import type stream from 'node:stream';
import {
  DEFAULT_RESEARCH_DEADLINE_MS,
  MAX_RESEARCH_DEADLINE_MS,
  PER_REQUEST_TIMEOUT_MS,
  MAX_REDIRECT_HOPS,
  MAX_RESPONSE_SIZE_BYTES,
  resolveEffectiveDeadlineMs,
} from './config.js';
import {
  DeepResearchError,
  ResearchConfigurationError,
  EmbeddedCredentialsRejectedError,
  UnsupportedSchemeError,
  SsrfBlockedError,
  ResponseSizeLimitExceededError,
  UnsupportedContentTypeError,
  PageFetchTimeoutError,
  MaxRedirectsExceededError,
  ResearchDeadlineExceededError,
  CycleExecutionAbortedError,
} from './errors.js';

// ============================================================================
// Public TypeScript Interfaces & Types
// ============================================================================

export interface SafePageFetcherOptions {
  /** Per-request network timeout ceiling in ms (default: 10,000; hard ceiling: 10,000). */
  timeoutMs?: number;
  /** Maximum redirect hops allowed per fetch operation (default: 3; hard ceiling: 3). */
  maxRedirects?: number;
  /** Maximum allowable response body size in bytes (default: 2,097,152 = 2 MiB; hard ceiling: 2 MiB). */
  maxResponseSizeBytes?: number;
  /** Custom User-Agent string. Throws ResearchConfigurationError if invalid or containing CRLF. */
  userAgent?: string;
  /**
   * Allowed Content-Type MIME types (default: ['text/html', 'application/xhtml+xml']).
   * Subsets are permitted; broadening to non-HTML types throws ResearchConfigurationError.
   */
  allowedContentTypes?: readonly string[];
  /**
   * Default custom sensitive header names to strip across cross-origin redirects
   * in addition to default sensitive headers (authorization, cookie, cookie2, proxy-authorization).
   * Merged case-insensitively with per-request sensitiveHeaders. Validated as RFC 9110 token strings.
   */
  sensitiveHeaders?: readonly string[];
}

export interface RequestFetchOptions {
  /** HTTP request method (default: 'GET'; supports 'GET', 'HEAD', 'POST'). */
  method?: 'GET' | 'HEAD' | 'POST' | string;
  /** Custom outgoing HTTP request headers. CRLF in header keys/values throws ResearchConfigurationError. */
  headers?: Record<string, string>;
  /** Request body for methods with payload (e.g. POST). Dropped on 301/302/303 redirects transitioning to GET. */
  body?: string | Buffer;
  /**
   * Caller-specified custom sensitive header names to strip across cross-origin redirects
   * in addition to default sensitive headers (authorization, cookie, cookie2, proxy-authorization).
   * Validated as RFC 9110 token strings.
   */
  sensitiveHeaders?: readonly string[];
  /** Optional AbortSignal for cooperative caller cancellation. */
  signal?: AbortSignal;
  /**
   * Absolute monotonic cycle-wide deadline timestamp in milliseconds (from performance.now()).
   * Mutually exclusive with deadlineMs. Validated: typeof === 'number' && Number.isFinite() && > 0.
   * Throws ResearchConfigurationError if NaN, Infinity, negative, or if (deadlineTimestamp - now) > 120,000.
   */
  deadlineTimestamp?: number;
  /**
   * Alternatively, a caller may pass a relative remaining deadline duration in milliseconds.
   * Mutually exclusive with deadlineTimestamp. Validated via resolveEffectiveDeadlineMs(deadlineMs).
   * Converted once: performance.now() + resolvedDeadlineMs.
   * Propagates native TypeError/RangeError directly from resolveEffectiveDeadlineMs.
   */
  deadlineMs?: number;
}

export interface FetchedPageResult {
  /** The initial request URL. */
  url: string;
  /** The final URL reached after following redirect hops. */
  finalUrl: string;
  /** HTTP response status code (e.g. 200). */
  statusCode: number;
  /** Normalized lowercase response headers. */
  headers: Record<string, string>;
  /** Decoded UTF-8 plain text / HTML body. */
  bodyText: string;
  /** Raw decompressed response buffer. */
  rawBuffer: Buffer;
  /** Resolved Content-Type MIME type. */
  contentType: string;
  /** Content-Length reported by server, if present. */
  contentLength: number | null;
  /** Total decompressed body size in bytes. */
  decompressedBytes: number;
  /** Total raw response body bytes received from http.IncomingMessage prior to decompression. */
  encodedBodyBytes: number;
  /** Total redirect hops traversed. */
  redirectCount: number;
  /** The validated physical IP address connected to (canonical normalized format). */
  remoteIp: string;
  /** ISO-8601 timestamp of fetch completion. */
  retrievalTimestamp: string;
}

export interface SafePageFetcherTestSeams {
  /**
   * Internal test seam for monotonic time.
   * Replaces performance.now() with a deterministic monotonic clock provider.
   */
  readonly monotonicClock?: () => number;
  /**
   * Internal test seam for system resolver lookups.
   * Returns system-resolver results in standard Node dns.lookup format.
   */
  readonly dnsResolver?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  /**
   * Internal test seam for single-hop transport.
   */
  readonly transport?: ISafeHttpTransport;
  /**
   * Internal test seam for raw socket connector.
   */
  readonly socketConnector?: (options: net.NetConnectOpts) => net.Socket;
  /**
   * Isolated test-only root CA certificate for HTTPS local servers.
   */
  readonly testCaCertificate?: string | Buffer;
  /**
   * Isolated test-only allowed loopback port (only active in non-production).
   */
  readonly allowedLoopbackPort?: number | readonly number[] | undefined;
}

export interface ISafeHttpTransport {
  executeSingleHop(
    target: PinnedTarget,
    hopTimeoutMs: number,
    _reqOptions: RequestFetchOptions,
    isDisposed: () => boolean,
    onSocketCreated?: ((sock: net.Socket) => void) | undefined
  ): Promise<SingleHopResult>;
}

export interface PinnedTarget {
  url: string;
  pinnedIp: string;
  hostname: string;
  port: number;
  isHttps: boolean;
  effectiveHeaders: Record<string, string>;
  method: string;
  body?: string | Buffer | undefined;
}

export interface SingleHopResult {
  statusCode: number;
  headers: Record<string, string>;
  bodyText: string;
  rawBuffer: Buffer;
  contentType: string;
  contentLength: number | null;
  decompressedBytes: number;
  encodedBodyBytes: number;
  remoteIp: string;
}

// ============================================================================
// Internal Test Seam Token
// ============================================================================

export const INTERNAL_TEST_SEAM_TOKEN = Symbol('INTERNAL_TEST_SEAM_TOKEN');

// ============================================================================
// Constants & Static CIDR Tables (100% Offline Static BigInt)
// ============================================================================

const DEFAULT_ALLOWED_CONTENT_TYPES = ['text/html', 'application/xhtml+xml'] as const;

export const DEFAULT_SENSITIVE_HEADERS = [
  'authorization',
  'cookie',
  'cookie2',
  'proxy-authorization',
] as const;

export const BUILTIN_SENSITIVE_HEADERS = [
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-csrf-token',
  'x-xsrf-token',
] as const;

const RFC_9110_TOKEN_REGEX = /^[a-zA-Z0-9!#$%&'*+\-.^_`|~]+$/;

interface Ipv4CidrEntry {
  cidr: string;
  network: bigint;
  mask: bigint;
  prefix: number;
  name: string;
}

interface Ipv6CidrEntry {
  cidr: string;
  network: bigint;
  mask: bigint;
  prefix: number;
  name: string;
}

function parseIpv4ToBigInt(ip: string): bigint {
  const parts = ip.split('.').map(Number);
  return (
    (BigInt(parts[0] ?? 0) << 24n) |
    (BigInt(parts[1] ?? 0) << 16n) |
    (BigInt(parts[2] ?? 0) << 8n) |
    BigInt(parts[3] ?? 0)
  );
}

function parseIpv6ToBigInt(ip: string): bigint {
  let clean = ip.toLowerCase();
  // Strip brackets
  clean = clean.replace(/^\[|\]$/g, '');

  // Handle IPv4-mapped notation (e.g. ::ffff:192.168.1.1)
  if (clean.includes('.')) {
    const lastColon = clean.lastIndexOf(':');
    const v4Part = clean.slice(lastColon + 1);
    const v4Parts = v4Part.split('.').map(Number);
    const v4Num =
      (BigInt(v4Parts[0] ?? 0) << 24n) |
      (BigInt(v4Parts[1] ?? 0) << 16n) |
      (BigInt(v4Parts[2] ?? 0) << 8n) |
      BigInt(v4Parts[3] ?? 0);
    const hexV4 =
      ((v4Num >> 16n) & 0xffffn).toString(16) + ':' + (v4Num & 0xffffn).toString(16);
    clean = clean.slice(0, lastColon + 1) + hexV4;
  }

  const doubleColonIndex = clean.indexOf('::');
  let groups: string[] = [];
  if (doubleColonIndex !== -1) {
    const leftPart = clean.slice(0, doubleColonIndex);
    const rightPart = clean.slice(doubleColonIndex + 2);
    const leftGroups = leftPart ? leftPart.split(':') : [];
    const rightGroups = rightPart ? rightPart.split(':') : [];
    const missingCount = 8 - (leftGroups.length + rightGroups.length);
    groups = [...leftGroups, ...Array(missingCount).fill('0'), ...rightGroups];
  } else {
    groups = clean.split(':');
  }

  let result = 0n;
  for (let i = 0; i < 8; i++) {
    result = (result << 16n) | BigInt(parseInt(groups[i] || '0', 16));
  }
  return result;
}

function makeIpv4Cidr(cidr: string, name: string): Ipv4CidrEntry {
  const parts = cidr.split('/');
  const ip = parts[0] ?? '';
  const prefixStr = parts[1] ?? '32';
  const prefix = parseInt(prefixStr, 10);
  const netBigInt = parseIpv4ToBigInt(ip);
  const mask = prefix === 0 ? 0n : ((0xffffffffn << BigInt(32 - prefix)) & 0xffffffffn);
  return { cidr, network: netBigInt & mask, mask, prefix, name };
}

function makeIpv6Cidr(cidr: string, name: string): Ipv6CidrEntry {
  const parts = cidr.split('/');
  const ip = parts[0] ?? '';
  const prefixStr = parts[1] ?? '128';
  const prefix = parseInt(prefixStr, 10);
  const netBigInt = parseIpv6ToBigInt(ip);
  const mask = prefix === 0 ? 0n : ((~0n << BigInt(128 - prefix)) & ((1n << 128n) - 1n));
  return { cidr, network: netBigInt & mask, mask, prefix, name };
}

// The exact 27 IPv4 prefixes (IANA Special-Purpose + Multicast)
const IPV4_BLOCKED_CIDRS: readonly Ipv4CidrEntry[] = [
  makeIpv4Cidr('0.0.0.0/8', '"This network"'),
  makeIpv4Cidr('0.0.0.0/32', '"This host on this network"'),
  makeIpv4Cidr('10.0.0.0/8', 'Private-Use'),
  makeIpv4Cidr('100.64.0.0/10', 'Shared Address Space'),
  makeIpv4Cidr('127.0.0.0/8', 'Loopback'),
  makeIpv4Cidr('169.254.0.0/16', 'Link Local'),
  makeIpv4Cidr('172.16.0.0/12', 'Private-Use'),
  makeIpv4Cidr('192.0.0.0/24', 'IETF Protocol Assignments'),
  makeIpv4Cidr('192.0.0.0/29', 'IPv4 Service Continuity Prefix'),
  makeIpv4Cidr('192.0.0.8/32', 'IPv4 dummy address'),
  makeIpv4Cidr('192.0.0.9/32', 'Port Control Protocol Anycast'),
  makeIpv4Cidr('192.0.0.10/32', 'Traversal Using Relays Anycast'),
  makeIpv4Cidr('192.0.0.170/32', 'NAT64/DNS64 Discovery'),
  makeIpv4Cidr('192.0.0.171/32', 'NAT64/DNS64 Discovery'),
  makeIpv4Cidr('192.0.2.0/24', 'Documentation (TEST-NET-1)'),
  makeIpv4Cidr('192.31.196.0/24', 'AS112-v4'),
  makeIpv4Cidr('192.52.193.0/24', 'AMT'),
  makeIpv4Cidr('192.88.99.0/24', 'Deprecated (6to4 Relay Anycast)'),
  makeIpv4Cidr('192.88.99.2/32', '6a44-relay anycast address'),
  makeIpv4Cidr('192.168.0.0/16', 'Private-Use'),
  makeIpv4Cidr('192.175.48.0/24', 'Direct Delegation AS112'),
  makeIpv4Cidr('198.18.0.0/15', 'Benchmarking'),
  makeIpv4Cidr('198.51.100.0/24', 'Documentation (TEST-NET-2)'),
  makeIpv4Cidr('203.0.113.0/24', 'Documentation (TEST-NET-3)'),
  makeIpv4Cidr('240.0.0.0/4', 'Reserved for Future Use'),
  makeIpv4Cidr('255.255.255.255/32', 'Limited Broadcast'),
  makeIpv4Cidr('224.0.0.0/4', 'Multicast Address Space'),
];

// The exact 34 RIR-allocated prefixes in 2000::/3
const IPV6_RIR_ALLOCATIONS: readonly Ipv6CidrEntry[] = [
  makeIpv6Cidr('2001:200::/23', 'APNIC'),
  makeIpv6Cidr('2001:400::/23', 'ARIN'),
  makeIpv6Cidr('2001:600::/23', 'RIPE NCC'),
  makeIpv6Cidr('2001:800::/22', 'RIPE NCC'),
  makeIpv6Cidr('2001:c00::/23', 'APNIC'),
  makeIpv6Cidr('2001:e00::/23', 'APNIC'),
  makeIpv6Cidr('2001:1200::/23', 'LACNIC'),
  makeIpv6Cidr('2001:1400::/22', 'RIPE NCC'),
  makeIpv6Cidr('2001:1800::/23', 'ARIN'),
  makeIpv6Cidr('2001:1a00::/23', 'RIPE NCC'),
  makeIpv6Cidr('2001:1c00::/22', 'RIPE NCC'),
  makeIpv6Cidr('2001:2000::/19', 'RIPE NCC'),
  makeIpv6Cidr('2001:4000::/23', 'RIPE NCC'),
  makeIpv6Cidr('2001:4200::/23', 'AFRINIC'),
  makeIpv6Cidr('2001:4400::/23', 'APNIC'),
  makeIpv6Cidr('2001:4600::/23', 'RIPE NCC'),
  makeIpv6Cidr('2001:4800::/23', 'ARIN'),
  makeIpv6Cidr('2001:4a00::/23', 'RIPE NCC'),
  makeIpv6Cidr('2001:4c00::/23', 'RIPE NCC'),
  makeIpv6Cidr('2001:5000::/20', 'RIPE NCC'),
  makeIpv6Cidr('2001:8000::/19', 'APNIC'),
  makeIpv6Cidr('2001:a000::/20', 'APNIC'),
  makeIpv6Cidr('2001:b000::/20', 'APNIC'),
  makeIpv6Cidr('2003::/18', 'RIPE NCC'),
  makeIpv6Cidr('2400::/12', 'APNIC'),
  makeIpv6Cidr('2410::/12', 'APNIC'),
  makeIpv6Cidr('2600::/12', 'ARIN'),
  makeIpv6Cidr('2610::/23', 'ARIN'),
  makeIpv6Cidr('2620::/23', 'ARIN'),
  makeIpv6Cidr('2630::/12', 'ARIN'),
  makeIpv6Cidr('2800::/12', 'LACNIC'),
  makeIpv6Cidr('2a00::/12', 'RIPE NCC'),
  makeIpv6Cidr('2a10::/12', 'RIPE NCC'),
  makeIpv6Cidr('2c00::/12', 'AFRINIC'),
];

// Special-purpose prefixes inside or adjacent to 2000::/3 rejected via LPM
const IPV6_SPECIAL_PURPOSE_CIDRS: readonly Ipv6CidrEntry[] = [
  makeIpv6Cidr('2001::/32', 'TEREDO'),
  makeIpv6Cidr('2001:1::1/128', 'Port Control Protocol Anycast'),
  makeIpv6Cidr('2001:1::2/128', 'TURN Anycast'),
  makeIpv6Cidr('2001:1::3/128', 'DNS-SD SRP Anycast'),
  makeIpv6Cidr('2001:2::/48', 'Benchmarking'),
  makeIpv6Cidr('2001:3::/32', 'AMT'),
  makeIpv6Cidr('2001:4:112::/48', 'AS112-v6'),
  makeIpv6Cidr('2001:5::/32', 'Historic LISP EID'),
  makeIpv6Cidr('2001:10::/28', 'Deprecated (ORCHID)'),
  makeIpv6Cidr('2001:20::/28', 'ORCHIDv2'),
  makeIpv6Cidr('2001:30::/28', 'Drone Remote ID DETs'),
  makeIpv6Cidr('2001:db8::/32', 'Documentation'),
  makeIpv6Cidr('2620:4f:8000::/48', 'Direct Delegation AS112 Service'),
  makeIpv6Cidr('3fff::/20', 'Documentation'),
  makeIpv6Cidr('100::/64', 'Discard-Only Address Block'),
  makeIpv6Cidr('100:0:0:1::/64', 'Dummy IPv6 Prefix'),
  makeIpv6Cidr('5f00::/16', 'Segment Routing (SRv6) SIDs'),
  makeIpv6Cidr('fc00::/7', 'Unique-Local'),
  makeIpv6Cidr('fe80::/10', 'Link-Local Unicast'),
  makeIpv6Cidr('ff00::/8', 'Multicast'),
  makeIpv6Cidr('::1/128', 'Loopback'),
  makeIpv6Cidr('::/128', 'Unspecified'),
];

// ============================================================================
// SafeDnsValidator Static Security Engine
// ============================================================================

export class SafeDnsValidator {
  /**
   * Evaluates if two IP representations evaluate to the exact same physical IP,
   * reconciling IPv6 zero compression, case, and IPv4-mapped IPv6 syntax.
   */
  public static areIpsEqual(
    ip1: string | undefined | null,
    ip2: string | undefined | null
  ): boolean {
    if (!ip1 || !ip2) return false;
    const clean1 = ip1.trim().replace(/^\[|\]$/g, '');
    const clean2 = ip2.trim().replace(/^\[|\]$/g, '');

    const fam1 = net.isIP(clean1);
    const fam2 = net.isIP(clean2);
    if (fam1 === 0 || fam2 === 0) return false;

    // Check if either is IPv4-mapped IPv6
    const isMapped1 = fam1 === 6 && clean1.toLowerCase().startsWith('::ffff:');
    const isMapped2 = fam2 === 6 && clean2.toLowerCase().startsWith('::ffff:');

    const effectiveFam1 = isMapped1 ? 4 : fam1;
    const effectiveFam2 = isMapped2 ? 4 : fam2;
    if (effectiveFam1 !== effectiveFam2) return false;

    try {
      if (effectiveFam1 === 4) {
        const v4_1 = isMapped1 ? clean1.slice('::ffff:'.length) : clean1;
        const v4_2 = isMapped2 ? clean2.slice('::ffff:'.length) : clean2;
        return parseIpv4ToBigInt(v4_1) === parseIpv4ToBigInt(v4_2);
      } else {
        return parseIpv6ToBigInt(clean1) === parseIpv6ToBigInt(clean2);
      }
    } catch {
      return false;
    }
  }

  /**
   * Validates an IP address against the complete 27 IPv4 and 34 IPv6 RIR specifications.
   * Throws SsrfBlockedError if the IP violates any security rule.
   * Returns normalized address and family.
   */
  public static validateIp(
    ip: string,
    allowedLoopbackPort?: number | readonly number[] | undefined,
    connectingPort?: number
  ): { address: string; family: 4 | 6 } {
    if (!ip || typeof ip !== 'string') {
      throw new SsrfBlockedError('Empty or invalid IP address format');
    }

    const clean = ip.trim().replace(/^\[|\]$/g, '');
    const family = net.isIP(clean);
    if (family === 0) {
      throw new SsrfBlockedError(`Invalid or malformed IP address: ${ip}`);
    }

    // Check for test seam loopback bypass (only permitted for exact port(s) in non-prod)
    const isAllowedPort =
      allowedLoopbackPort !== undefined &&
      connectingPort !== undefined &&
      (typeof allowedLoopbackPort === 'number'
        ? connectingPort === allowedLoopbackPort
        : (allowedLoopbackPort as readonly number[]).includes(connectingPort));

    if (isAllowedPort && (clean === '127.0.0.1' || clean === '::1')) {
      return { address: clean, family: family as 4 | 6 };
    }

    // ------------------------------------------------------------------------
    // IPv4 Validation (27 CIDRs)
    // ------------------------------------------------------------------------
    if (family === 4) {
      // Validate strict dotted-decimal format (reject octal, hex, dword obfuscation)
      const octets = clean.split('.');
      if (octets.length !== 4) {
        throw new SsrfBlockedError(`Malformed IPv4 address format: ${ip}`);
      }
      for (const oct of octets) {
        if (!/^(0|[1-9]\d*)$/.test(oct) || parseInt(oct, 10) > 255) {
          throw new SsrfBlockedError(`Obfuscated or out-of-range IPv4 address: ${ip}`);
        }
      }

      const num = parseIpv4ToBigInt(clean);
      const matches = IPV4_BLOCKED_CIDRS.filter((c) => (num & c.mask) === c.network);
      if (matches.length > 0) {
        // Longest-Prefix Match (LPM)
        matches.sort((a, b) => b.prefix - a.prefix);
        const best = matches[0];
        const matchedCidr = best ? best.cidr : 'unknown';
        throw new SsrfBlockedError(
          `Destination IP ${clean} falls within blocked CIDR range ${matchedCidr}`
        );
      }

      return { address: clean, family: 4 };
    }

    // ------------------------------------------------------------------------
    // IPv6 Validation (5-Step Algorithm)
    // ------------------------------------------------------------------------
    const lower = clean.toLowerCase();

    // Step 2: Prohibited Transition Format Rejection
    // Teredo (2001::/32)
    if (
      lower.startsWith('2001:0:') ||
      lower.startsWith('2001:0000:') ||
      lower === '2001::' ||
      lower.startsWith('2001::')
    ) {
      const parts = lower.split(':');
      if (parts[0] === '2001' && (parts[1] === '' || parts[1] === '0' || parts[1] === '0000')) {
        throw new SsrfBlockedError(
          'Teredo transition prefix 2001::/32 is disallowed by security policy'
        );
      }
    }

    // 6to4 (2002::/16)
    if (lower.startsWith('2002:')) {
      throw new SsrfBlockedError(
        '6to4 transition prefix 2002::/16 is disallowed by security policy'
      );
    }

    // ISATAP (*:0000:5efe:* or *:0200:5efe:* or *:5efe:*)
    if (
      lower.includes(':5efe:') ||
      lower.includes(':0000:5efe:') ||
      lower.includes(':0200:5efe:')
    ) {
      throw new SsrfBlockedError(
        'ISATAP transition address format is disallowed by security policy'
      );
    }

    // Local-Use NAT64 (64:ff9b:1::/48)
    if (lower.startsWith('64:ff9b:1:') || lower.startsWith('0064:ff9b:0001:')) {
      throw new SsrfBlockedError(
        'Local-use NAT64 prefix 64:ff9b:1::/48 is non-globally reachable'
      );
    }

    // Deprecated IPv4-Compatible IPv6 (::/96)
    if (lower.startsWith('::') && !lower.startsWith('::ffff:') && lower !== '::' && lower !== '::1') {
      const rest = lower.slice(2);
      if (rest.includes('.') || (rest.split(':').length <= 2 && !rest.includes('::'))) {
        throw new SsrfBlockedError(
          'Deprecated IPv4-compatible IPv6 prefix ::/96 is disallowed by security policy'
        );
      }
    }

    // Step 3: IPv4-Mapped IPv6 (::ffff:0:0/96)
    if (lower.startsWith('::ffff:')) {
      const rest = lower.slice('::ffff:'.length);
      let v4Str = '';
      if (rest.includes('.')) {
        v4Str = rest;
      } else {
        const hexParts = rest.split(':');
        if (hexParts.length === 2) {
          const h1 = parseInt(hexParts[0] ?? '0', 16);
          const h2 = parseInt(hexParts[1] ?? '0', 16);
          v4Str = `${(h1 >> 8) & 0xff}.${h1 & 0xff}.${(h2 >> 8) & 0xff}.${h2 & 0xff}`;
        }
      }
      if (v4Str && net.isIPv4(v4Str)) {
        // Validate against complete IPv4 policy
        return SafeDnsValidator.validateIp(v4Str, allowedLoopbackPort, connectingPort);
      }
    }

    // Step 4: Well-Known NAT64 (64:ff9b::/96)
    if (lower.startsWith('64:ff9b::')) {
      const rest = lower.slice('64:ff9b::'.length);
      let v4Str = '';
      if (rest.includes('.')) {
        v4Str = rest;
      } else {
        const hexParts = rest.split(':');
        if (hexParts.length === 2) {
          const h1 = parseInt(hexParts[0] ?? '0', 16);
          const h2 = parseInt(hexParts[1] ?? '0', 16);
          v4Str = `${(h1 >> 8) & 0xff}.${h1 & 0xff}.${(h2 >> 8) & 0xff}.${h2 & 0xff}`;
        }
      }
      if (v4Str && net.isIPv4(v4Str)) {
        // Validate against complete IPv4 policy
        SafeDnsValidator.validateIp(v4Str, allowedLoopbackPort, connectingPort);
        return { address: lower, family: 6 };
      }
    }

    // Step 5: Pure IPv6 GUA Positive Gating & LPM Evaluation
    const num = parseIpv6ToBigInt(clean);

    // GUA 2000::/3 Check (leading 3 bits == 001)
    const guaMask = (~0n << (128n - 3n)) & ((1n << 128n) - 1n);
    const guaNet = parseIpv6ToBigInt('2000::');
    if ((num & guaMask) !== guaNet) {
      // Check if it matches a known special CIDR for clearer error
      const specialMatch = IPV6_SPECIAL_PURPOSE_CIDRS.find((c) => (num & c.mask) === c.network);
      if (specialMatch) {
        throw new SsrfBlockedError(
          `Destination IP ${clean} falls within blocked CIDR range ${specialMatch.cidr}`
        );
      }
      throw new SsrfBlockedError(
        `Destination IP ${clean} falls outside valid IPv6 global unicast address space 2000::/3`
      );
    }

    // Match against special-purpose CIDRs inside 2000::/3
    const specialMatches = IPV6_SPECIAL_PURPOSE_CIDRS.filter((c) => (num & c.mask) === c.network);
    // Match against RIR allocations
    const rirMatches = IPV6_RIR_ALLOCATIONS.filter((c) => (num & c.mask) === c.network);

    if (rirMatches.length === 0) {
      // Unallocated space inside 2000::/3 (Fails closed!)
      throw new SsrfBlockedError(
        `Destination IP ${clean} falls within unallocated IANA reserved address space`
      );
    }

    // LPM Disambiguation between special-purpose blocks and RIR allocations
    if (specialMatches.length > 0) {
      specialMatches.sort((a, b) => b.prefix - a.prefix);
      rirMatches.sort((a, b) => b.prefix - a.prefix);
      const topSpecial = specialMatches[0];
      const topRir = rirMatches[0];
      if (topSpecial && topRir && topSpecial.prefix >= topRir.prefix) {
        throw new SsrfBlockedError(
          `Destination IP ${clean} falls within blocked CIDR range ${topSpecial.cidr}`
        );
      }
    }

    return { address: lower, family: 6 };
  }

  /**
   * Validates target URL scheme and rejects embedded user credentials.
   */
  public static validateUrl(rawUrl: string): URL {
    if (!rawUrl || typeof rawUrl !== 'string') {
      throw new UnsupportedSchemeError('Empty or invalid URL string');
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new UnsupportedSchemeError(`Malformed URL: ${rawUrl}`);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new UnsupportedSchemeError(
        `Unsupported protocol scheme: ${parsed.protocol}. Only http: and https: are allowed.`
      );
    }

    if (parsed.username || parsed.password) {
      throw new EmbeddedCredentialsRejectedError(
        'Target URL contains embedded credentials which are strictly prohibited'
      );
    }

    return parsed;
  }

  /**
   * Resolves a hostname using system resolver and validates ALL returned addresses.
   * Fail-Closed Policy: Any single blocked address rejects the entire lookup.
   */
  public static async resolveAndValidate(
    hostname: string,
    port: number,
    resolver?: ((hostname: string) => Promise<Array<{ address: string; family: number }>>) | undefined,
    allowedLoopbackPort?: number | readonly number[] | undefined
  ): Promise<string> {
    const cleanHost = hostname.replace(/^\[|\]$/g, '');

    // Check if hostname is an IP literal
    if (net.isIP(cleanHost) !== 0) {
      const validated = SafeDnsValidator.validateIp(cleanHost, allowedLoopbackPort, port);
      return validated.address;
    }

    const defaultResolver = async (h: string) => {
      const records = await dns.promises.lookup(h, { all: true, verbatim: true });
      return records;
    };

    const actualResolver = resolver ?? defaultResolver;
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await actualResolver(cleanHost);
    } catch (err: any) {
      throw new DeepResearchError(`DNS lookup failed for ${cleanHost}: ${err.message}`);
    }

    if (!addresses || addresses.length === 0) {
      throw new DeepResearchError(`DNS query for ${cleanHost} returned zero records`);
    }

    // Fail-Closed Mixed-Answer Policy: Validate EVERY address
    for (const record of addresses) {
      try {
        SafeDnsValidator.validateIp(record.address, allowedLoopbackPort, port);
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          throw new SsrfBlockedError(
            `DNS query for ${cleanHost} returned non-public IP ${record.address}; failing closed`
          );
        }
        throw err;
      }
    }

    // All passed; return first address
    const first = addresses[0];
    if (!first) {
      throw new SsrfBlockedError('Hostname resolved to zero IP addresses');
    }
    return first.address;
  }

  /**
   * Computes origin tuple: (scheme, hostname, effectivePort)
   */
  public static getOrigin(url: URL): string {
    const effectivePort = url.port || (url.protocol === 'https:' ? '443' : '80');
    return `${url.protocol}//${url.hostname.toLowerCase()}:${effectivePort}`;
  }

  public static isSameOrigin(u1: URL, u2: URL): boolean {
    return SafeDnsValidator.getOrigin(u1) === SafeDnsValidator.getOrigin(u2);
  }
}

// ============================================================================
// SafeHttpAgent & SafeHttpsAgent
// ============================================================================

export class SafeHttpAgent extends http.Agent {
  constructor(
    private readonly pinnedIp: string,
    _originalHost: string,
    private readonly socketConnector?: ((options: net.NetConnectOpts) => net.Socket) | undefined,
    options?: http.AgentOptions | undefined
  ) {
    super({
      keepAlive: false,
      maxSockets: 1,
      ...options,
    });
  }

  override createConnection(
    options: http.ClientRequestArgs,
    oncreate?: ((err: Error | null, socket: stream.Duplex) => void) | undefined
  ): stream.Duplex {
    const rawPort = (options as { port?: number | string }).port;
    const port = typeof rawPort === 'string' ? parseInt(rawPort, 10) : (rawPort ?? 80);
    const connectOpts: net.NetConnectOpts = { host: this.pinnedIp, port };

    const rawSocket = this.socketConnector
      ? this.socketConnector(connectOpts)
      : net.connect(connectOpts);

    let agentSettled = false;
    const settleAgent = (err: Error | null, sock?: net.Socket) => {
      if (agentSettled) return;
      agentSettled = true;
      if (oncreate) {
        if (err) {
          oncreate(err, undefined as unknown as stream.Duplex);
        } else if (sock) {
          oncreate(null, sock as unknown as stream.Duplex);
        }
      }
    };

    rawSocket.once('connect', () => {
      const peerAddress = rawSocket.remoteAddress;
      if (!peerAddress || !SafeDnsValidator.areIpsEqual(peerAddress, this.pinnedIp)) {
        const mismatchError = new SsrfBlockedError(
          `Connected TCP socket remoteAddress ${peerAddress ?? 'unknown'} does not match validated address ${this.pinnedIp}`
        );
        process.nextTick(() => rawSocket.destroy(mismatchError));
        settleAgent(mismatchError);
        return;
      }
      settleAgent(null, rawSocket);
    });

    rawSocket.once('error', (err) => {
      settleAgent(err);
    });

    return (oncreate ? null : rawSocket) as unknown as stream.Duplex;
  }
}

export class SafeHttpsAgent extends https.Agent {
  constructor(
    private readonly pinnedIp: string,
    private readonly originalHost: string,
    private readonly testCa?: string | Buffer,
    private readonly socketConnector?: (options: net.NetConnectOpts) => net.Socket,
    options?: https.AgentOptions
  ) {
    super({
      keepAlive: false,
      maxSockets: 1,
      ...options,
    });
  }

  override createConnection(
    options: http.ClientRequestArgs,
    oncreate?: ((err: Error | null, socket: stream.Duplex) => void) | undefined
  ): stream.Duplex {
    const rawPort = (options as { port?: number | string }).port;
    const port = typeof rawPort === 'string' ? parseInt(rawPort, 10) : (rawPort ?? 443);
    const connectOpts: net.NetConnectOpts = { host: this.pinnedIp, port };

    const tcpSocket = this.socketConnector
      ? this.socketConnector(connectOpts)
      : net.connect(connectOpts);

    let agentSettled = false;
    let tlsSocket: tls.TLSSocket | null = null;

    const settleAgent = (err: Error | null, sock?: net.Socket) => {
      if (agentSettled) return;
      agentSettled = true;
      if (oncreate) {
        if (err) {
          oncreate(err, undefined as unknown as stream.Duplex);
        } else if (sock) {
          oncreate(null, sock as unknown as stream.Duplex);
        }
      }
    };

    tcpSocket.once('error', (err) => {
      settleAgent(err);
    });

    tcpSocket.once('connect', () => {
      if (agentSettled) {
        tcpSocket.destroy();
        return;
      }

      const rawPeer = tcpSocket.remoteAddress;

      // PRE-TLS PEER VERIFICATION (Zero ClientHello bytes sent on mismatch!)
      if (!rawPeer || !SafeDnsValidator.areIpsEqual(rawPeer, this.pinnedIp)) {
        const mismatchError = new SsrfBlockedError(
          `Connected TCP socket remoteAddress ${rawPeer ?? 'unknown'} does not match validated address ${this.pinnedIp}`
        );
        process.nextTick(() => tcpSocket.destroy(mismatchError));
        settleAgent(mismatchError);
        return;
      }

      const cleanHost = this.originalHost.replace(/^\[|\]$/g, '');
      const isIpLiteral = net.isIP(cleanHost) !== 0;
      const servername = isIpLiteral ? undefined : this.originalHost;

      tlsSocket = tls.connect({
        socket: tcpSocket,
        host: this.originalHost,
        servername,
        rejectUnauthorized: true,
        ca: this.testCa,
      });

      tlsSocket.once('error', (err) => {
        if (!agentSettled) {
          tcpSocket.destroy();
          settleAgent(new DeepResearchError(`TLS verification failed: ${err.message}`));
        }
      });

      tlsSocket.once('secureConnect', () => {
        // POST-TLS DEFENSE-IN-DEPTH PEER VERIFICATION
        const securePeer = tlsSocket!.remoteAddress;
        if (!securePeer || !SafeDnsValidator.areIpsEqual(securePeer, this.pinnedIp)) {
          const mismatchError = new SsrfBlockedError(
            `TLS socket remoteAddress ${securePeer ?? 'unknown'} does not match validated address ${this.pinnedIp}`
          );
          process.nextTick(() => tlsSocket!.destroy(mismatchError));
          settleAgent(mismatchError);
          return;
        }

        settleAgent(null, tlsSocket!);
      });
    });

    return (oncreate ? null : tcpSocket) as unknown as stream.Duplex;
  }
}

// ============================================================================
// SafeHttpTransport Single-Hop Client
// ============================================================================

export class SafeHttpTransport implements ISafeHttpTransport {
  constructor(
    private readonly maxResponseSizeBytes: number = MAX_RESPONSE_SIZE_BYTES,
    private readonly allowedContentTypes: readonly string[] = DEFAULT_ALLOWED_CONTENT_TYPES,
    private readonly testCaCertificate?: string | Buffer | undefined,
    private readonly socketConnector?: ((options: net.NetConnectOpts) => net.Socket) | undefined
  ) {}

  public executeSingleHop(
    target: PinnedTarget,
    hopTimeoutMs: number,
    _reqOptions: RequestFetchOptions,
    isDisposed: () => boolean,
    onSocketCreated?: ((sock: net.Socket) => void) | undefined
  ): Promise<SingleHopResult> {
    return new Promise<SingleHopResult>((resolve, reject) => {
      let hopSettled = false;
      let hopTimer: NodeJS.Timeout | null = null;
      let req: http.ClientRequest | null = null;
      let activeStream: NodeJS.ReadableStream | null = null;

      const cleanup = () => {
        if (hopTimer) {
          clearTimeout(hopTimer);
          hopTimer = null;
        }
      };

      const settleHop = (err: Error | null, result?: SingleHopResult) => {
        if (hopSettled) return;
        hopSettled = true;
        cleanup();
        if (err) {
          if (req && !req.destroyed) req.destroy();
          reject(err);
        } else {
          resolve(result!);
        }
      };

      if (isDisposed()) {
        settleHop(new CycleExecutionAbortedError('Fetch operation already disposed'));
        return;
      }

      // Schedule per-hop timeout
      hopTimer = setTimeout(() => {
        settleHop(new PageFetchTimeoutError(`Page fetch operation timed out after ${hopTimeoutMs} ms`));
      }, hopTimeoutMs);

      const agent = target.isHttps
        ? new SafeHttpsAgent(
            target.pinnedIp,
            target.hostname,
            this.testCaCertificate,
            this.socketConnector
          )
        : new SafeHttpAgent(target.pinnedIp, target.hostname, this.socketConnector);

      const requestModule = target.isHttps ? https : http;

      const parsedUrl = new URL(target.url);
      const reqHeaders = { ...target.effectiveHeaders };

      const options: http.RequestOptions = {
        protocol: parsedUrl.protocol,
        hostname: target.hostname,
        port: target.port,
        path: parsedUrl.pathname + parsedUrl.search,
        method: target.method,
        headers: reqHeaders,
        agent,
      };

      try {
        req = requestModule.request(options, (res) => {
          if (hopSettled || isDisposed()) {
            res.destroy();
            return;
          }

          const statusCode = res.statusCode ?? 200;
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (v !== undefined) {
              headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
            }
          }

          // If redirect (301, 302, 303, 307, 308), return immediately without reading body
          if ([301, 302, 303, 307, 308].includes(statusCode)) {
            res.destroy();
            settleHop(null, {
              statusCode,
              headers,
              bodyText: '',
              rawBuffer: Buffer.alloc(0),
              contentType: headers['content-type'] ?? '',
              contentLength: null,
              decompressedBytes: 0,
              encodedBodyBytes: 0,
              remoteIp: target.pinnedIp,
            });
            return;
          }

          // Fast-fail Content-Length check
          const clHeader = headers['content-length'];
          let contentLength: number | null = null;
          if (clHeader) {
            contentLength = parseInt(clHeader, 10);
            if (!Number.isNaN(contentLength) && contentLength > this.maxResponseSizeBytes) {
              res.destroy();
              settleHop(
                new ResponseSizeLimitExceededError(
                  `Content-Length ${contentLength} exceeds maximum allowed size (2 MB)`
                )
              );
              return;
            }
          }

          // Content-Type validation
          const rawContentType = headers['content-type'] ?? '';
          const mimeType = (rawContentType.split(';')[0] ?? '').trim().toLowerCase();
          const isAllowedType = this.allowedContentTypes.some(
            (allowed) => mimeType === allowed.toLowerCase() || mimeType.startsWith(allowed.toLowerCase())
          );

          if (rawContentType && !isAllowedType) {
            res.destroy();
            settleHop(
              new UnsupportedContentTypeError(
                `Unsupported Content-Type: ${rawContentType}. Only HTML and XHTML are supported.`
              )
            );
            return;
          }

          // Streaming with byte limit accounting
          let encodedBytes = 0;
          let decompressedBytes = 0;
          const chunks: Buffer[] = [];

          res.on('data', (chunk: Buffer) => {
            encodedBytes += chunk.length;
            if (encodedBytes > this.maxResponseSizeBytes) {
              res.destroy();
              settleHop(
                new ResponseSizeLimitExceededError(
                  `HTTP response encoded body stream exceeded maximum allowed size (2 MB)`
                )
              );
            }
          });

          // Decompression handling
          const contentEncoding = (headers['content-encoding'] || '').toLowerCase();
          let decompressor: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null = null;

          if (contentEncoding === 'gzip') {
            decompressor = zlib.createGunzip();
          } else if (contentEncoding === 'deflate') {
            decompressor = zlib.createInflate();
          } else if (contentEncoding === 'br') {
            decompressor = zlib.createBrotliDecompress();
          }

          activeStream = decompressor ? res.pipe(decompressor) : res;

          activeStream.on('data', (chunk: Buffer) => {
            decompressedBytes += chunk.length;
            if (decompressedBytes > this.maxResponseSizeBytes) {
              if (decompressor) decompressor.destroy();
              res.destroy();
              settleHop(
                new ResponseSizeLimitExceededError(
                  `Decompressed response body exceeded maximum allowed size (2 MB)`
                )
              );
              return;
            }
            chunks.push(chunk);
          });

          activeStream.on('end', () => {
            const rawBuffer = Buffer.concat(chunks);
            const bodyText = rawBuffer.toString('utf8');
            settleHop(null, {
              statusCode,
              headers,
              bodyText,
              rawBuffer,
              contentType: mimeType || 'text/html',
              contentLength,
              decompressedBytes,
              encodedBodyBytes: encodedBytes,
              remoteIp: target.pinnedIp,
            });
          });

          activeStream.on('error', (err) => {
            settleHop(err);
          });
        });

        req.on('socket', (sock: net.Socket) => {
          if (onSocketCreated) {
            onSocketCreated(sock);
          }
        });

        req.on('error', (err) => {
          settleHop(err);
        });

        if (target.body) {
          req.write(target.body);
        }
        req.end();
      } catch (err: any) {
        settleHop(err);
      }
    });
  }
}

// ============================================================================
// SafePageFetcher Production Orchestrator
// ============================================================================

export class SafePageFetcher {
  private readonly timeoutMs: number;
  private readonly maxRedirects: number;
  private readonly maxResponseSizeBytes: number;
  private readonly userAgent: string;
  private readonly allowedContentTypes: readonly string[];
  private readonly sensitiveHeaders: readonly string[];

  // Internal test seams
  private readonly clock: () => number;
  private readonly dnsResolver?: ((hostname: string) => Promise<Array<{ address: string; family: number }>>) | undefined;
  private readonly transport: ISafeHttpTransport;
  private readonly allowedLoopbackPort?: number | readonly number[] | undefined;

  constructor(options?: SafePageFetcherOptions, seams?: SafePageFetcherTestSeams) {
    if (seams && process.env.NODE_ENV === 'production') {
      throw new ResearchConfigurationError(
        'Test seams are strictly forbidden in production'
      );
    }

    // 1. timeoutMs validation (ceiling <= PER_REQUEST_TIMEOUT_MS)
    if (options?.timeoutMs !== undefined) {
      const t = options.timeoutMs;
      if (typeof t !== 'number' || !Number.isInteger(t) || t <= 0 || t > PER_REQUEST_TIMEOUT_MS) {
        throw new ResearchConfigurationError(
          `Invalid SafePageFetcher configuration: timeoutMs must be a positive integer <= ${PER_REQUEST_TIMEOUT_MS} (received ${t})`
        );
      }
      this.timeoutMs = t;
    } else {
      this.timeoutMs = PER_REQUEST_TIMEOUT_MS;
    }

    // 2. maxRedirects validation (ceiling <= MAX_REDIRECT_HOPS)
    if (options?.maxRedirects !== undefined) {
      const mr = options.maxRedirects;
      if (typeof mr !== 'number' || !Number.isInteger(mr) || mr < 0 || mr > MAX_REDIRECT_HOPS) {
        throw new ResearchConfigurationError(
          `Invalid SafePageFetcher configuration: maxRedirects must be a non-negative integer <= ${MAX_REDIRECT_HOPS} (received ${mr})`
        );
      }
      this.maxRedirects = mr;
    } else {
      this.maxRedirects = MAX_REDIRECT_HOPS;
    }

    // 3. maxResponseSizeBytes validation (ceiling <= MAX_RESPONSE_SIZE_BYTES)
    if (options?.maxResponseSizeBytes !== undefined) {
      const ms = options.maxResponseSizeBytes;
      if (typeof ms !== 'number' || !Number.isInteger(ms) || ms <= 0 || ms > MAX_RESPONSE_SIZE_BYTES) {
        throw new ResearchConfigurationError(
          `Invalid SafePageFetcher configuration: maxResponseSizeBytes must be a positive integer <= ${MAX_RESPONSE_SIZE_BYTES} (received ${ms})`
        );
      }
      this.maxResponseSizeBytes = ms;
    } else {
      this.maxResponseSizeBytes = MAX_RESPONSE_SIZE_BYTES;
    }

    // 4. userAgent validation
    if (options?.userAgent !== undefined) {
      const ua = options.userAgent;
      if (
        typeof ua !== 'string' ||
        ua.trim().length === 0 ||
        ua.length > 256 ||
        ua.includes('\r') ||
        ua.includes('\n') ||
        !/^[\x20-\x7E]*$/.test(ua)
      ) {
        throw new ResearchConfigurationError(
          `Invalid SafePageFetcher configuration: userAgent contains illegal characters or exceeds limit`
        );
      }
      this.userAgent = ua;
    } else {
      this.userAgent = 'InflouraResearchBot/1.0 (+https://infloura.com/bot)';
    }

    // 5. allowedContentTypes validation
    if (options?.allowedContentTypes !== undefined) {
      const act = options.allowedContentTypes;
      if (!Array.isArray(act) || act.length === 0) {
        throw new ResearchConfigurationError(
          `Invalid SafePageFetcher configuration: allowedContentTypes cannot be empty`
        );
      }
      for (const t of act) {
        if (typeof t !== 'string' || (!t.includes('text/html') && !t.includes('application/xhtml+xml'))) {
          throw new ResearchConfigurationError(
            `Invalid SafePageFetcher configuration: broadening allowedContentTypes to non-HTML is forbidden`
          );
        }
      }
      this.allowedContentTypes = [...act];
    } else {
      this.allowedContentTypes = DEFAULT_ALLOWED_CONTENT_TYPES;
    }

    // 6. sensitiveHeaders validation
    if (options?.sensitiveHeaders !== undefined) {
      for (const h of options.sensitiveHeaders) {
        if (typeof h !== 'string' || !RFC_9110_TOKEN_REGEX.test(h)) {
          throw new ResearchConfigurationError(
            `Invalid SafePageFetcher configuration: sensitive header '${h}' is not a valid RFC 9110 token`
          );
        }
      }
      this.sensitiveHeaders = options.sensitiveHeaders.map((h) => h.toLowerCase());
    } else {
      this.sensitiveHeaders = [];
    }

    // Test seams setup
    this.clock = seams?.monotonicClock ?? (() => performance.now());
    this.dnsResolver = seams?.dnsResolver;
    this.allowedLoopbackPort = seams?.allowedLoopbackPort;
    this.transport =
      seams?.transport ??
      new SafeHttpTransport(
        this.maxResponseSizeBytes,
        this.allowedContentTypes,
        seams?.testCaCertificate,
        seams?.socketConnector
      );
  }

  public async fetch(url: string, reqOptions?: RequestFetchOptions): Promise<FetchedPageResult> {
    let isDisposed = false;
    let operationSettled = false;
    let abortListener: (() => void) | null = null;
    let cycleDeadlineTimer: NodeJS.Timeout | null = null;
    const activeSockets = new Set<net.Socket>();

    const teardown = () => {
      if (isDisposed) return;
      isDisposed = true;
      if (cycleDeadlineTimer) {
        clearTimeout(cycleDeadlineTimer);
        cycleDeadlineTimer = null;
      }
      if (abortListener && reqOptions?.signal) {
        reqOptions.signal.removeEventListener('abort', abortListener);
      }
      for (const sock of activeSockets) {
        if (!sock.destroyed) sock.destroy();
      }
      activeSockets.clear();
    };

    return new Promise<FetchedPageResult>(async (resolve, reject) => {
      const settleOperation = (err: Error | null, res?: FetchedPageResult) => {
        if (operationSettled) return;
        operationSettled = true;
        teardown();
        if (err) {
          reject(err);
        } else {
          resolve(res!);
        }
      };

      // 1. Pre-flight Cancellation
      if (reqOptions?.signal?.aborted) {
        settleOperation(new CycleExecutionAbortedError('Cycle execution aborted by caller signal'));
        return;
      }

      // 2. Monotonic Deadline Contract & Mutual Exclusivity
      if (reqOptions?.deadlineTimestamp !== undefined && reqOptions?.deadlineMs !== undefined) {
        settleOperation(
          new ResearchConfigurationError(
            'Cannot specify both deadlineTimestamp and deadlineMs; provide exactly one deadline option'
          )
        );
        return;
      }

      const now = this.clock();
      let deadlineTimestamp: number;

      if (reqOptions?.deadlineTimestamp !== undefined) {
        const dt = reqOptions.deadlineTimestamp;
        if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) {
          settleOperation(
            new ResearchConfigurationError(
              'Invalid deadlineTimestamp: must be a positive finite monotonic timestamp'
            )
          );
          return;
        }
        if (dt - now > MAX_RESEARCH_DEADLINE_MS) {
          settleOperation(
            new ResearchConfigurationError(
              'deadlineTimestamp exceeds maximum allowable research cycle budget of 120,000 ms from current time'
            )
          );
          return;
        }
        deadlineTimestamp = dt;
      } else if (reqOptions?.deadlineMs !== undefined) {
        try {
          const resolved = resolveEffectiveDeadlineMs(reqOptions.deadlineMs);
          deadlineTimestamp = now + resolved;
        } catch (err: any) {
          settleOperation(err);
          return;
        }
      } else {
        deadlineTimestamp = now + DEFAULT_RESEARCH_DEADLINE_MS;
      }

      const initialRemaining = deadlineTimestamp - now;
      if (initialRemaining <= 0) {
        settleOperation(
          new ResearchDeadlineExceededError(
            'Iterative deep research deadline exceeded before fetch initiation'
          )
        );
        return;
      }

      // Schedule global deadline timer
      cycleDeadlineTimer = setTimeout(() => {
        settleOperation(
          new ResearchDeadlineExceededError(
            `Total iterative deep research deadline of ${MAX_RESEARCH_DEADLINE_MS} ms exceeded`
          )
        );
      }, Math.max(1, Math.floor(initialRemaining)));

      // Wire AbortSignal
      if (reqOptions?.signal) {
        abortListener = () => {
          settleOperation(
            new CycleExecutionAbortedError('Cycle execution aborted by caller signal')
          );
        };
        reqOptions.signal.addEventListener('abort', abortListener, { once: true });
      }

      // Effective sensitive header set
      const allSensitiveHeaders = new Set<string>([
        ...DEFAULT_SENSITIVE_HEADERS,
        ...BUILTIN_SENSITIVE_HEADERS,
        ...this.sensitiveHeaders,
      ]);

      if (reqOptions?.sensitiveHeaders) {
        for (const h of reqOptions.sensitiveHeaders) {
          if (typeof h !== 'string' || !RFC_9110_TOKEN_REGEX.test(h)) {
            settleOperation(
              new ResearchConfigurationError(
                `Invalid request sensitive header: '${h}' is not a valid RFC 9110 token`
              )
            );
            return;
          }
          allSensitiveHeaders.add(h.toLowerCase());
        }
      }

      // Request headers & method
      let currentMethod = (reqOptions?.method || 'GET').toUpperCase();
      let currentBody = reqOptions?.body;
      const currentHeaders: Record<string, string> = {
        'user-agent': this.userAgent,
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'accept-encoding': 'gzip, deflate, br',
      };

      if (reqOptions?.headers) {
        for (const [k, v] of Object.entries(reqOptions.headers)) {
          if (k.includes('\r') || k.includes('\n') || v.includes('\r') || v.includes('\n')) {
            settleOperation(
              new ResearchConfigurationError('Header injection detected: CRLF in header key or value')
            );
            return;
          }
          currentHeaders[k.toLowerCase()] = v;
        }
      }

      let currentUrl = url;
      const visitedUrls = new Set<string>();
      let hopCount = 0;

      // ----------------------------------------------------------------------
      // Multi-Hop Redirect Loop
      // ----------------------------------------------------------------------
      while (hopCount <= this.maxRedirects) {
        if (operationSettled || isDisposed) return;

        // Re-check monotonic clock before each hop
        const currentClock = this.clock();
        if (currentClock >= deadlineTimestamp) {
          settleOperation(
            new ResearchDeadlineExceededError(
              `Total iterative deep research deadline of ${MAX_RESEARCH_DEADLINE_MS} ms exceeded`
            )
          );
          return;
        }

        // Validate URL syntax and scheme
        let parsedUrl: URL;
        try {
          parsedUrl = SafeDnsValidator.validateUrl(currentUrl);
        } catch (err: any) {
          settleOperation(err);
          return;
        }

        visitedUrls.add(currentUrl);

        // DNS resolution and IP policy validation
        const port = parsedUrl.port
          ? parseInt(parsedUrl.port, 10)
          : parsedUrl.protocol === 'https:'
          ? 443
          : 80;

        let pinnedIp: string;
        try {
          pinnedIp = await SafeDnsValidator.resolveAndValidate(
            parsedUrl.hostname,
            port,
            this.dnsResolver,
            this.allowedLoopbackPort
          );
        } catch (err: any) {
          settleOperation(err);
          return;
        }

        if (operationSettled || isDisposed) return;

        // Calculate dynamic hop timeout
        const remainingCycleBudget = deadlineTimestamp - this.clock();
        if (remainingCycleBudget <= 0) {
          settleOperation(
            new ResearchDeadlineExceededError(
              `Total iterative deep research deadline of ${MAX_RESEARCH_DEADLINE_MS} ms exceeded`
            )
          );
          return;
        }
        const dynamicHopTimeout = Math.min(this.timeoutMs, remainingCycleBudget);

        const target: PinnedTarget = {
          url: currentUrl,
          pinnedIp,
          hostname: parsedUrl.hostname,
          port,
          isHttps: parsedUrl.protocol === 'https:',
          effectiveHeaders: { ...currentHeaders },
          method: currentMethod,
          body: currentBody,
        };

        let hopResult: SingleHopResult;
        try {
          hopResult = await this.transport.executeSingleHop(
            target,
            dynamicHopTimeout,
            reqOptions || {},
            () => isDisposed || operationSettled,
            (sock) => {
              activeSockets.add(sock);
              sock.once('close', () => activeSockets.delete(sock));
            }
          );
        } catch (err: any) {
          if (
            err instanceof PageFetchTimeoutError &&
            (this.clock() >= deadlineTimestamp || dynamicHopTimeout < this.timeoutMs)
          ) {
            settleOperation(
              new ResearchDeadlineExceededError(
                `Total iterative deep research deadline of ${MAX_RESEARCH_DEADLINE_MS} ms exceeded`
              )
            );
            return;
          }
          settleOperation(err);
          return;
        }

        if (operationSettled || isDisposed) return;

        // Terminal response received (2xx, 4xx, 5xx, or non-redirect 3xx)
        if (![301, 302, 303, 307, 308].includes(hopResult.statusCode)) {
          settleOperation(null, {
            url,
            finalUrl: currentUrl,
            statusCode: hopResult.statusCode,
            headers: hopResult.headers,
            bodyText: hopResult.bodyText,
            rawBuffer: hopResult.rawBuffer,
            contentType: hopResult.contentType,
            contentLength: hopResult.contentLength,
            decompressedBytes: hopResult.decompressedBytes,
            encodedBodyBytes: hopResult.encodedBodyBytes,
            redirectCount: hopCount,
            remoteIp: hopResult.remoteIp,
            retrievalTimestamp: new Date().toISOString(),
          });
          return;
        }

        // Redirect received
        hopCount++;
        if (hopCount > this.maxRedirects) {
          settleOperation(
            new MaxRedirectsExceededError(
              `HTTP redirect chain exceeded maximum allowed hop limit (${this.maxRedirects} redirects)`
            )
          );
          return;
        }

        const location = hopResult.headers['location'];
        if (!location) {
          // No location header; return as terminal response
          settleOperation(null, {
            url,
            finalUrl: currentUrl,
            statusCode: hopResult.statusCode,
            headers: hopResult.headers,
            bodyText: '',
            rawBuffer: Buffer.alloc(0),
            contentType: hopResult.contentType,
            contentLength: null,
            decompressedBytes: 0,
            encodedBodyBytes: 0,
            redirectCount: hopCount - 1,
            remoteIp: hopResult.remoteIp,
            retrievalTimestamp: new Date().toISOString(),
          });
          return;
        }

        let nextUrlParsed: URL;
        try {
          nextUrlParsed = new URL(location, currentUrl);
        } catch {
          settleOperation(new UnsupportedSchemeError(`Malformed redirect Location URL: '${location}'`));
          return;
        }

        const nextUrl = nextUrlParsed.toString();

        // Loop detection
        if (visitedUrls.has(nextUrl)) {
          settleOperation(new MaxRedirectsExceededError(`Redirect loop detected: ${nextUrl}`));
          return;
        }

        // Cross-Origin check & Credential Stripping
        const isCrossOrigin = !SafeDnsValidator.isSameOrigin(parsedUrl, nextUrlParsed);
        if (isCrossOrigin) {
          // Permanently strip all sensitive headers
          for (const k of Object.keys(currentHeaders)) {
            if (allSensitiveHeaders.has(k.toLowerCase())) {
              delete currentHeaders[k];
            }
          }
        }

        // RFC 9110 Method & Body Transitions
        if (hopResult.statusCode === 301 || hopResult.statusCode === 302) {
          if (currentMethod === 'POST') {
            currentMethod = 'GET';
            currentBody = undefined;
            delete currentHeaders['content-length'];
            delete currentHeaders['content-type'];
            delete currentHeaders['transfer-encoding'];
          }
        } else if (hopResult.statusCode === 303) {
          if (currentMethod === 'HEAD') {
            // Preserve HEAD verbatim
            currentMethod = 'HEAD';
            currentBody = undefined;
          } else {
            // All other methods transition to GET
            currentMethod = 'GET';
            currentBody = undefined;
            delete currentHeaders['content-length'];
            delete currentHeaders['content-type'];
            delete currentHeaders['transfer-encoding'];
          }
        } else if (hopResult.statusCode === 307 || hopResult.statusCode === 308) {
          // Method, body, and body headers preserved verbatim
        }

        currentUrl = nextUrl;
      }
    });
  }
}

// ============================================================================
// Internal Factory for Unit & Integration Testing
// ============================================================================

export function _createSafePageFetcherForTesting(
  token: symbol,
  options?: SafePageFetcherOptions,
  testSeams?: SafePageFetcherTestSeams
): SafePageFetcher {
  if (token !== INTERNAL_TEST_SEAM_TOKEN) {
    throw new ResearchConfigurationError('Invalid test seam token: unauthorized test factory access');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new ResearchConfigurationError('Test seams are strictly forbidden in production');
  }
  return new SafePageFetcher(options, testSeams);
}
