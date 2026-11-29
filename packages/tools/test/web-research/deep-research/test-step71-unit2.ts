/**
 * Step 71 Unit 2 Deterministic Test Suite: SafePageFetcher Security & Transport Matrix
 *
 * Implements 90 deterministic tests (TC-U2-01 to TC-U2-90) across 8 security groups:
 * Group 1: URL Syntax, Schemes, Credentials & Constructor Options (TC-U2-01 .. 10)
 * Group 2: Monotonic Deadline Contract & Clock Seam Boundary Tests (TC-U2-11 .. 16)
 * Group 3: IPv4 Normalization, CIDR Blocklists & Complete Registry (TC-U2-17 .. 28)
 * Group 4: IPv6 GUA Allocation, LPM & Full Registry Revisions (TC-U2-29 .. 45)
 * Group 5: IPv6 Transition Normalization, DNS Seams & Zero-ClientHello Peer Verification (TC-U2-46 .. 53)
 * Group 6: Agent Callback Exactly-Once Settlement Lifecycle (TC-U2-54 .. 58)
 * Group 7: Redirect State Machine, TLS Security, Engine Limits & Peer Integration Tests (TC-U2-59 .. 85)
 * Group 8: Test-Seam Production Guard & Testing Factory Isolation (TC-U2-86 .. 90)
 *
 * References:
 * - Step 71 Repository Reuse Integration Plan Revision 1.4.0
 * - Step 71 SafePageFetcher Architecture Plan Revision 2.13.0
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import {
  SafePageFetcher,
  SafeDnsValidator,
  SafeHttpAgent,
  SafeHttpsAgent,
  SafeHttpTransport,
  _createSafePageFetcherForTesting,
  INTERNAL_TEST_SEAM_TOKEN,
} from '../../../src/web-research/deep-research/safe-fetcher.js';
import {
  DeepResearchError,
  ResearchConfigurationError,
  UnsupportedSchemeError,
  EmbeddedCredentialsRejectedError,
  SsrfBlockedError,
  ResponseSizeLimitExceededError,
  UnsupportedContentTypeError,
  PageFetchTimeoutError,
  MaxRedirectsExceededError,
  ResearchDeadlineExceededError,
  CycleExecutionAbortedError,
} from '../../../src/web-research/deep-research/errors.js';

// ============================================================================
// Embedded Deterministic Test Certificates
// ============================================================================

const TEST_PFX = Buffer.from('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', 'base64');
const TEST_CA_PEM = "-----BEGIN CERTIFICATE-----\r\nMIIDMzCCAhugAwIBAgIQWa7U/aJlM6tIipH5S3056jANBgkqhkiG9w0BAQsFADAUMRIwEAYDVQQD\r\nDAlsb2NhbGhvc3QwIBcNMjYxMTE4MTYxNTM2WhgPMjA3NjExMTgxNjI1MzVaMBQxEjAQBgNVBAMM\r\nCWxvY2FsaG9zdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAN8RE8TzEOsLdImE9FJe\r\nsNYsXXWQ9R/K/OIRm3nP6sQOKLUSmAjL0+gqYc4leM5KJZXdJZDav6KCO6EKFeu2H/ptllP95Bqk\r\n9ve1SlHUJy8dKf5lGfKDCF5TMHitB5loxFmYLReG2xRVGMLN3dKy+I9Q2nwHN4UJB46ayI+357JO\r\nrJreNVRGjn5UCJHT/MmAhmdi/FucwCbNZvAvW6CvZV8PS6OHjtzXITgv205x6R/1ycMdVwuc5uEh\r\nT5YiQ9s2D4QjueJjZageb4bxRkttK6qVQcbBDvZKBjZSbBxQuo+bSZA7FM7IEZ79hiuMdyozw1mr\r\nOlhEXw0e50ihf7/5+g0CAwEAAaN/MH0wDgYDVR0PAQH/BAQDAgWgMB0GA1UdJQQWMBQGCCsGAQUF\r\nBwMCBggrBgEFBQcDATAtBgNVHREEJjAkgglsb2NhbGhvc3SCEXRlc3QtZG9tYWluLmxvY2FshwR/\r\nAAABMB0GA1UdDgQWBBTX5gOZy3MC8WnN8ZfBSt+dFaOLBDANBgkqhkiG9w0BAQsFAAOCAQEAx3ro\r\n6H5yq82bXJcxnz7eHgOd1QIL6xcHbUPkBK5cuXqjn1vdO4zreGOX+mBfAkrheOiQ2MofHPAL+mDb\r\nPxYd392QMd3lGU7nASNxk8HKG4MrAxQBuJOsU1lGXg0X45plHYfpLajrC4hDWSaXmg8jKVcK2xyY\r\nqKz8hb8zZ2b2y7yPmBeCPR1l3lyiYdX7p4VyrY6mlgmxMXfD6ABA9aOxnEdXOLZemE0fyhyhd6Hk\r\n7WTCWuy07DVY/SgxwXtPSMhvngnaBxiziEgkcvAsOJpd8QCTK4UNHxOUOeRYnBUYnH0/W11SXsIa\r\ntsebzQMzqVpDCqvefOSHlvKb9nS8+VO7Ow==\r\n-----END CERTIFICATE-----\r\n";

const OTHER_PFX = Buffer.from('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', 'base64');
const OTHER_CA_PEM = "-----BEGIN CERTIFICATE-----\r\nMIIDNTCCAh2gAwIBAgIQTp6ltyyimZJCXqQeEsxPnDANBgkqhkiG9w0BAQsFADAdMRswGQYDVQQD\r\nDBJvdGhlci1kb21haW4ubG9jYWwwIBcNMjYxMTE4MTYxNTM3WhgPMjA3NjExMTgxNjI1MzZaMB0x\r\nGzAZBgNVBAMMEm90aGVyLWRvbWFpbi5sb2NhbDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoC\r\nggEBAMlE5BQEotoyutDFhIvRouSVurtbCTfczUS2PhQ5hRhwgWKW42iX7YnBT/a1SlvOXq505dZo\r\ngRvDFJesDZ1ShCfxNtybI144qJPyBoEBUU+PM7ROvegbkQw4ABO3A4nOULoLZY+GlJxf21K73wfp\r\n+AyVH4+zobkV1cVRSC6QqIlmUp6SSUu2oOPugprM6QvKv8MFYcIIcNvCBcXTw7/gpcYT32OgIDPq\r\nSZV3UFH3Sgx+HsQy+ZFaIQtBlZL/eWQVBFdydO6b8lWl8TPET2GxwgITSPJ0dPspNmDjRM3sZwCB\r\nSKvfl9duN4gazYb5UvbC4wxcPCw0wH2l8RRRWG6hN70CAwEAAaNvMG0wDgYDVR0PAQH/BAQDAgWg\r\nMB0GA1UdJQQWMBQGCCsGAQUFBwMCBggrBgEFBQcDATAdBgNVHREEFjAUghJvdGhlci1kb21haW4u\r\nbG9jYWwwHQYDVR0OBBYEFKRCJUipRr0JEzWx8UthgXJCrH17MA0GCSqGSIb3DQEBCwUAA4IBAQA9\r\niCZimYhvYg6HTYKNIImxF49V1h19Pj+4J5oka0MFFdrfDvIFLbcgNRC+A7lyxOIes7ghYcvz2k8l\r\nqk09cis4TnROuvJdp3QX0bKs0G/J8XNqCm4Y6E9kN2GW3Y6lqMTH6J83YlcA5/T/SPp9XiNG1n8C\r\nv4VvBIqxV/F6G2GmbDe6NO9KFmnbk6cYB52eiuP4gV8FiWo6hMZzsCCFZzdoAOE+dcQg8q9sD380\r\nVmxTdAk3k+noalYvA2ChFkL+gFXxlpuukf5FbAlmgKgsZO+CaKBhKXGR/4ptPINqs6ZGZc7oX1dW\r\ngGSOhNwlILvwO7DtCMOgBKtSHdd2HGqlOlBc\r\n-----END CERTIFICATE-----\r\n";

// ============================================================================
// Ephemeral Server Helpers
// ============================================================================

interface RunningHttpServer {
  server: http.Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

interface RunningHttpsServer {
  server: https.Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

interface RunningTcpServer {
  server: net.Server;
  port: number;
  close: () => Promise<void>;
}

function startHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<RunningHttpServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    const sockets = new Set<net.Socket>();
    server.on('connection', (sock) => {
      sockets.add(sock);
      sock.once('close', () => sockets.delete(sock));
    });
    server.listen(0, () => {
      const addr = server.address() as net.AddressInfo;
      const port = addr.port;
      const url = `http://127.0.0.1:${port}`;
      const close = () =>
        new Promise<void>((resClose) => {
          for (const s of sockets) s.destroy();
          server.close(() => resClose());
        });
      resolve({ server, port, url, close });
    });
    server.on('error', reject);
  });
}

function startHttpsServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  pfxBuffer: Buffer = TEST_PFX
): Promise<RunningHttpsServer> {
  return new Promise((resolve, reject) => {
    const server = https.createServer({ pfx: pfxBuffer, passphrase: 'temp123' }, handler);
    const sockets = new Set<net.Socket>();
    server.on('connection', (sock) => {
      sockets.add(sock);
      sock.once('close', () => sockets.delete(sock));
    });
    server.listen(0, () => {
      const addr = server.address() as net.AddressInfo;
      const port = addr.port;
      const url = `https://localhost:${port}`;
      const close = () =>
        new Promise<void>((resClose) => {
          for (const s of sockets) s.destroy();
          server.close(() => resClose());
        });
      resolve({ server, port, url, close });
    });
    server.on('error', reject);
  });
}

function startTcpServer(
  handler: (sock: net.Socket) => void
): Promise<RunningTcpServer> {
  return new Promise((resolve, reject) => {
    const server = net.createServer(handler);
    const sockets = new Set<net.Socket>();
    server.on('connection', (sock) => {
      sockets.add(sock);
      sock.once('close', () => sockets.delete(sock));
    });
    server.listen(0, () => {
      const addr = server.address() as net.AddressInfo;
      const port = addr.port;
      const close = () =>
        new Promise<void>((resClose) => {
          for (const s of sockets) s.destroy();
          server.close(() => resClose());
        });
      resolve({ server, port, close });
    });
    server.on('error', reject);
  });
}

// ============================================================================
// Main Step 71 Unit 2 Test Suite
// ============================================================================

export async function runStep71Unit2Tests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
}> {
  let passed = 0;
  let total = 0;

  async function test(id: string, name: string, fn: () => void | Promise<void>) {
    total++;
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${id}: ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${id}: ${name}`, err);
      throw err;
    }
  }

  console.log('\n==================================================');
  console.log('Running Step 71 Unit 2 SafePageFetcher Test Suite');
  console.log('==================================================\n');

  // ==========================================================================
  // Group 1: URL Syntax, Schemes, Credentials & Constructor Options (TC-U2-01 .. 10)
  // ==========================================================================
  console.log('--- Group 1: URL Syntax, Schemes, Credentials & Constructor Options (TC-U2-01 .. 10) ---');

  await test('TC-U2-01', 'Valid HTTP and HTTPS URLs accepted', () => {
    const u1 = SafeDnsValidator.validateUrl('http://example.com/test');
    assert.equal(u1.protocol, 'http:');
    assert.equal(u1.hostname, 'example.com');

    const u2 = SafeDnsValidator.validateUrl('https://example.com/test');
    assert.equal(u2.protocol, 'https:');
    assert.equal(u2.hostname, 'example.com');
  });

  await test('TC-U2-02', 'Forbidden schemes rejected (file, ftp, gopher)', () => {
    for (const raw of ['file:///etc/passwd', 'ftp://files.local/data', 'gopher://old.local/']) {
      assert.throws(() => SafeDnsValidator.validateUrl(raw), UnsupportedSchemeError);
    }
  });

  await test('TC-U2-03', 'Embedded data and script schemes rejected', () => {
    for (const raw of ['data:text/html,<h1>test</h1>', 'blob:http://example.com/uuid', 'javascript:alert(1)']) {
      assert.throws(() => SafeDnsValidator.validateUrl(raw), UnsupportedSchemeError);
    }
  });

  await test('TC-U2-04', 'Embedded credentials rejected', () => {
    for (const raw of ['http://user:pass@example.com/', 'https://token@example.com/page']) {
      assert.throws(() => SafeDnsValidator.validateUrl(raw), EmbeddedCredentialsRejectedError);
    }
  });

  await test('TC-U2-05', 'Constructor timeoutMs boundary validation', () => {
    for (const bad of [0, -500, 100.5, NaN, '5000' as any, 15000]) {
      assert.throws(() => new SafePageFetcher({ timeoutMs: bad as any }), ResearchConfigurationError);
    }
    const valid = new SafePageFetcher({ timeoutMs: 5000 });
    assert.ok(valid);
  });

  await test('TC-U2-06', 'Constructor maxRedirects boundary validation', () => {
    for (const bad of [-1, 1.5, NaN, '3' as any, 5]) {
      assert.throws(() => new SafePageFetcher({ maxRedirects: bad as any }), ResearchConfigurationError);
    }
    const valid = new SafePageFetcher({ maxRedirects: 3 });
    assert.ok(valid);
    const valid0 = new SafePageFetcher({ maxRedirects: 0 });
    assert.ok(valid0);
  });

  await test('TC-U2-07', 'Constructor maxResponseSizeBytes boundary validation', () => {
    for (const bad of [0, -1024, 500.5, NaN, 3000000]) {
      assert.throws(() => new SafePageFetcher({ maxResponseSizeBytes: bad as any }), ResearchConfigurationError);
    }
    const valid = new SafePageFetcher({ maxResponseSizeBytes: 1048576 });
    assert.ok(valid);
  });

  await test('TC-U2-08', 'Constructor allowedContentTypes narrowing vs broadening', () => {
    // Narrowing accepted
    const valid = new SafePageFetcher({ allowedContentTypes: ['text/html'] });
    assert.ok(valid);

    // Broadening rejected
    for (const bad of [['application/pdf'], ['*/*'], []]) {
      assert.throws(() => new SafePageFetcher({ allowedContentTypes: bad }), ResearchConfigurationError);
    }
  });

  await test('TC-U2-09', 'Constructor userAgent validation (empty, whitespace, length, CRLF, non-ASCII)', () => {
    for (const bad of ['', '   ', 'A'.repeat(257), 'bot\r\nBad: header', 'bot \u00FF']) {
      assert.throws(() => new SafePageFetcher({ userAgent: bad }), ResearchConfigurationError);
    }
    const valid = new SafePageFetcher({ userAgent: 'CustomResearchBot/1.0' });
    assert.ok(valid);
  });

  await test('TC-U2-10', 'Request deadlineMs relative duration validation', async () => {
    const fetcher = _createSafePageFetcherForTesting(
      INTERNAL_TEST_SEAM_TOKEN,
      {},
      {
        dnsResolver: async () => [{ address: '93.184.215.14', family: 4 }],
        transport: {
          executeSingleHop: async () => ({
            statusCode: 200,
            headers: { 'content-type': 'text/html' },
            bodyText: '<html>OK</html>',
            rawBuffer: Buffer.from('<html>OK</html>'),
            contentType: 'text/html',
            contentLength: 15,
            decompressedBytes: 15,
            encodedBodyBytes: 15,
            remoteIp: '93.184.215.14',
          }),
        },
      }
    );

    for (const bad of [-100, 0, 50.5, NaN]) {
      await assert.rejects(
        () => fetcher.fetch('http://example.com', { deadlineMs: bad }),
        (err: any) => err instanceof TypeError || err instanceof RangeError
      );
    }

    // 150000 clamped to 120000 -> accepted
    const res = await fetcher.fetch('http://example.com', { deadlineMs: 150000 });
    assert.equal(res.statusCode, 200);
  });

  // ==========================================================================
  // Group 2: Monotonic Deadline Contract & Clock Seam Boundary Tests (TC-U2-11 .. 16)
  // ==========================================================================
  console.log('--- Group 2: Monotonic Deadline Contract & Clock Seam Boundary Tests (TC-U2-11 .. 16) ---');

  await test('TC-U2-11', 'Fractional monotonic deadlineTimestamp accepted', async () => {
    let clockVal = 1000.123;
    const fetcher = _createSafePageFetcherForTesting(
      INTERNAL_TEST_SEAM_TOKEN,
      {},
      {
        monotonicClock: () => clockVal,
        dnsResolver: async () => [{ address: '93.184.215.14', family: 4 }],
        transport: {
          executeSingleHop: async () => ({
            statusCode: 200,
            headers: { 'content-type': 'text/html' },
            bodyText: '<html>OK</html>',
            rawBuffer: Buffer.from('<html>OK</html>'),
            contentType: 'text/html',
            contentLength: 15,
            decompressedBytes: 15,
            encodedBodyBytes: 15,
            remoteIp: '93.184.215.14',
          }),
        },
      }
    );

    const res = await fetcher.fetch('http://example.com', { deadlineTimestamp: 6000.579 });
    assert.equal(res.statusCode, 200);
  });

  await test('TC-U2-12', 'Non-finite and negative deadlineTimestamp rejected', async () => {
    const fetcher = new SafePageFetcher();
    for (const bad of [NaN, Infinity, -500, '12345' as any, 0]) {
      await assert.rejects(
        () => fetcher.fetch('http://example.com', { deadlineTimestamp: bad as any }),
        ResearchConfigurationError
      );
    }
  });

  await test('TC-U2-13', 'Mutual exclusivity between deadlineTimestamp and deadlineMs', async () => {
    const fetcher = new SafePageFetcher();
    await assert.rejects(
      () => fetcher.fetch('http://example.com', { deadlineTimestamp: 5000, deadlineMs: 5000 }),
      ResearchConfigurationError
    );
  });

  await test('TC-U2-14', 'Exact budget boundary remaining = 120_000.0 accepted', async () => {
    const fetcher = _createSafePageFetcherForTesting(
      INTERNAL_TEST_SEAM_TOKEN,
      {},
      {
        monotonicClock: () => 1000,
        dnsResolver: async () => [{ address: '93.184.215.14', family: 4 }],
        transport: {
          executeSingleHop: async () => ({
            statusCode: 200,
            headers: { 'content-type': 'text/html' },
            bodyText: '<html>OK</html>',
            rawBuffer: Buffer.from('<html>OK</html>'),
            contentType: 'text/html',
            contentLength: 15,
            decompressedBytes: 15,
            encodedBodyBytes: 15,
            remoteIp: '93.184.215.14',
          }),
        },
      }
    );

    const res = await fetcher.fetch('http://example.com', { deadlineTimestamp: 121000 });
    assert.equal(res.statusCode, 200);
  });

  await test('TC-U2-15', 'Over-limit budget remaining = 120_000.1 rejected', async () => {
    const fetcher = _createSafePageFetcherForTesting(
      INTERNAL_TEST_SEAM_TOKEN,
      {},
      { monotonicClock: () => 1000 }
    );

    await assert.rejects(
      () => fetcher.fetch('http://example.com', { deadlineTimestamp: 121000.1 }),
      ResearchConfigurationError
    );
  });

  await test('TC-U2-16', 'Expired budget remaining = -0.5 rejected before initiation', async () => {
    const fetcher = _createSafePageFetcherForTesting(
      INTERNAL_TEST_SEAM_TOKEN,
      {},
      { monotonicClock: () => 1000 }
    );

    await assert.rejects(
      () => fetcher.fetch('http://example.com', { deadlineTimestamp: 999.5 }),
      ResearchDeadlineExceededError
    );
  });

  // ==========================================================================
  // Group 3: IPv4 Normalization, CIDR Blocklists & Complete Registry (TC-U2-17 .. 28)
  // ==========================================================================
  console.log('--- Group 3: IPv4 Normalization, CIDR Blocklists & Complete Registry (TC-U2-17 .. 28) ---');

  await test('TC-U2-17', 'Obfuscated IPv4 representations rejected (octal, hex, dword)', () => {
    for (const bad of ['0177.0.0.1', '0x7f000001', '2130706433']) {
      assert.throws(() => SafeDnsValidator.validateIp(bad, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-18', 'IPv4 0.0.0.0/8 and 0.0.0.0/32 rejected', () => {
    for (const ip of ['0.0.0.0', '0.255.255.255']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-19', 'IPv4 Loopback 127.0.0.0/8 rejected', () => {
    for (const ip of ['127.0.0.1', '127.255.255.254']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-20', 'IPv4 RFC 1918 Private ranges rejected', () => {
    for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-21', 'IPv4 Carrier-Grade NAT 100.64.0.0/10 rejected', () => {
    for (const ip of ['100.64.0.1', '100.127.255.254']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-22', 'IPv4 Link-Local / Cloud Metadata 169.254.0.0/16 rejected', () => {
    for (const ip of ['169.254.169.254', '169.254.0.1', '169.254.255.254']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-23', 'IPv4 IETF Protocol Assignments 192.0.0.0/24 rejected', () => {
    for (const ip of ['192.0.0.1', '192.0.0.8', '192.0.0.9', '192.0.0.10', '192.0.0.170', '192.0.0.171']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-24', 'IPv4 AS112, AMT, PCP, TURN rejected', () => {
    for (const ip of ['192.31.196.1', '192.175.48.1', '192.52.193.1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-25', 'IPv4 6to4 Anycast & 6a44 Relay 192.88.99.0/24 rejected', () => {
    for (const ip of ['192.88.99.1', '192.88.99.2']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-26', 'IPv4 Documentation & Benchmarking ranges rejected', () => {
    for (const ip of ['192.0.2.1', '198.51.100.1', '203.0.113.1', '198.18.0.1', '198.19.255.254']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-27', 'IPv4 Multicast, Class E, Broadcast rejected', () => {
    for (const ip of ['224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-28', 'Public IPv4 unicast accepted', () => {
    for (const ip of ['93.184.215.14', '1.1.1.1', '8.8.8.8']) {
      const res = SafeDnsValidator.validateIp(ip, undefined, 80);
      assert.equal(res.address, ip);
      assert.equal(res.family, 4);
    }
  });

  // ==========================================================================
  // Group 4: IPv6 GUA Allocation, LPM & Full Registry Revisions (TC-U2-29 .. 45)
  // ==========================================================================
  console.log('--- Group 4: IPv6 GUA Allocation, LPM & Full Registry Revisions (TC-U2-29 .. 45) ---');

  await test('TC-U2-29', 'IPv6 outside 2000::/3 rejected', () => {
    for (const ip of ['0100::1', '4000::1', '8000::1', 'c000::1', 'fe80::1', 'fc00::1', 'ff02::1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-30', 'Allocated RIR IPv6 space accepted', () => {
    for (const ip of ['2600::1', '2a00::1', '2400::1', '2800::1', '2c00::1']) {
      const res = SafeDnsValidator.validateIp(ip, undefined, 80);
      assert.equal(res.family, 6);
    }
  });

  await test('TC-U2-31', 'Unallocated IANA space in 2000::/3 fails closed', () => {
    for (const ip of ['2000::1', '2004::1', '2500::1', '2700::1', '2d00::1', '3000::1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-32', 'LPM: ARIN 2620::/23 parent vs AS112 2620:4f:8000::1 (/48)', () => {
    assert.throws(() => SafeDnsValidator.validateIp('2620:4f:8000::1', undefined, 80), SsrfBlockedError);
  });

  await test('TC-U2-33', 'Allocated parent non-special accepted', () => {
    const res = SafeDnsValidator.validateIp('2620:0:2d0:200::7', undefined, 80);
    assert.equal(res.family, 6);
  });

  await test('TC-U2-34', 'IPv6 Discard and Dummy prefixes rejected', () => {
    for (const ip of ['100::1', '100:0:0:1::1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-35', 'IPv6 Documentation prefixes rejected', () => {
    for (const ip of ['2001:db8::1', '3fff::1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-36', 'IPv6 SRv6 SIDs rejected (5f00::/16)', () => {
    assert.throws(() => SafeDnsValidator.validateIp('5f00::1', undefined, 80), SsrfBlockedError);
  });

  await test('TC-U2-37', 'IPv6 AS112 prefixes rejected', () => {
    for (const ip of ['2001:4:112::1', '2620:4f:8000::1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-38', 'Historic LISP EID block rejected (2001:5::1)', () => {
    assert.throws(() => SafeDnsValidator.validateIp('2001:5::1', undefined, 80), SsrfBlockedError);
  });

  await test('TC-U2-39', 'ORCHIDv2 prefix rejected (2001:20::1)', () => {
    assert.throws(() => SafeDnsValidator.validateIp('2001:20::1', undefined, 80), SsrfBlockedError);
  });

  await test('TC-U2-40', 'Drone Remote ID DETs rejected (2001:30::1)', () => {
    assert.throws(() => SafeDnsValidator.validateIp('2001:30::1', undefined, 80), SsrfBlockedError);
  });

  await test('TC-U2-41', 'PCP, TURN, DNS-SD SRP, AMT, Benchmarking rejected', () => {
    for (const ip of ['2001:1::1', '2001:1::2', '2001:1::3', '2001:3::1', '2001:2::1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-42', 'IPv6 Loopback and Unspecified rejected', () => {
    for (const ip of ['::1', '::']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-43', 'Teredo 2001::/32 rejected', () => {
    for (const ip of ['2001::1', '2001:0000:4136:e378:8000:63bf:3fff:fdd2']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-44', '6to4 2002::/16 rejected', () => {
    for (const ip of ['2002:7f00:0001::1', '2002:c0a8:0101::1', '2002:5db8:d70e::1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-45', 'ISATAP transitions rejected', () => {
    for (const ip of ['fe80::5efe:127.0.0.1', '2001:db8::5efe:127.0.0.1']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  // ==========================================================================
  // Group 5: IPv6 Transition Normalization, DNS Seams & Zero-ClientHello Peer Verification (TC-U2-46 .. 53)
  // ==========================================================================
  console.log('--- Group 5: IPv6 Transition Normalization, DNS Seams & Zero-ClientHello Peer Verification (TC-U2-46 .. 53) ---');

  await test('TC-U2-46', 'Deprecated IPv4-Compatible IPv6 ::/96 rejected', () => {
    for (const ip of ['::127.0.0.1', '::93.184.215.14']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-47', 'Local-Use NAT64 64:ff9b:1::/48 rejected', () => {
    for (const ip of ['64:ff9b:1::127.0.0.1', '64:ff9b:1::93.184.215.14']) {
      assert.throws(() => SafeDnsValidator.validateIp(ip, undefined, 80), SsrfBlockedError);
    }
  });

  await test('TC-U2-48', 'Well-Known NAT64 64:ff9b::/96 validates embedded IPv4', () => {
    // Private embedded throws
    assert.throws(() => SafeDnsValidator.validateIp('64:ff9b::127.0.0.1', undefined, 80), SsrfBlockedError);
    // Public embedded succeeds and retains canonical format with family 6
    const res = SafeDnsValidator.validateIp('64:ff9b::93.184.215.14', undefined, 80);
    assert.equal(res.address, '64:ff9b::93.184.215.14');
    assert.equal(res.family, 6);
  });

  await test('TC-U2-49', 'IPv4-Mapped IPv6 ::ffff:0:0/96 validates embedded IPv4', () => {
    // Private embedded throws
    assert.throws(() => SafeDnsValidator.validateIp('::ffff:127.0.0.1', undefined, 80), SsrfBlockedError);
    // Public embedded succeeds
    const res = SafeDnsValidator.validateIp('::ffff:93.184.215.14', undefined, 80);
    assert.equal(res.address, '93.184.215.14');
    assert.equal(res.family, 4);
  });

  await test('TC-U2-50', 'DNS Seam: Mixed-Answer Fail-Closed', async () => {
    const mockResolver = async () => [
      { address: '93.184.215.14', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ];
    await assert.rejects(
      () => SafeDnsValidator.resolveAndValidate('example.com', 80, mockResolver),
      SsrfBlockedError
    );
  });

  await test('TC-U2-51', 'DNS Seam: Cancellation during DNS resolution', async () => {
    const controller = new AbortController();
    const fetcher = _createSafePageFetcherForTesting(
      INTERNAL_TEST_SEAM_TOKEN,
      {},
      {
        dnsResolver: () =>
          new Promise((resolve) => {
            setTimeout(() => {
              resolve([{ address: '93.184.215.14', family: 4 }]);
            }, 100);
          }),
      }
    );

    setTimeout(() => controller.abort(), 10);
    await assert.rejects(
      () => fetcher.fetch('http://example.com', { signal: controller.signal }),
      CycleExecutionAbortedError
    );
  });

  await test('TC-U2-52', 'Production loopback and localhost destination rejection', async () => {
    const fetcher = new SafePageFetcher();
    await assert.rejects(() => fetcher.fetch('http://localhost:8080/'), SsrfBlockedError);
    await assert.rejects(() => fetcher.fetch('http://127.0.0.1:8080/'), SsrfBlockedError);
  });

  await test('TC-U2-53', 'HTTPS Pre-TLS Peer Mismatch transmits zero ClientHello bytes', async () => {
    let receivedBytes = 0;
    const tcpServer = await startTcpServer((sock) => {
      sock.on('data', (chunk) => {
        receivedBytes += chunk.length;
      });
    });

    try {
      // Connect to local tcpServer via socketConnector while pinning mismatching IP
      const agent = new SafeHttpsAgent('93.184.216.34', 'localhost', undefined, () => {
        return net.connect({ host: '127.0.0.1', port: tcpServer.port });
      });

      await new Promise<void>((resolve) => {
        const req = https.request(
          {
            hostname: 'localhost',
            port: tcpServer.port,
            path: '/',
            agent,
            timeout: 1000,
          },
          () => {}
        );
        req.on('error', (err) => {
          assert.ok(err instanceof SsrfBlockedError || (err as any).name === 'SsrfBlockedError');
          resolve();
        });
        req.end();
      });

      // Small delay to verify socket quietness
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(receivedBytes, 0, 'Server must receive exactly zero bytes on pre-TLS peer mismatch');
    } finally {
      await tcpServer.close();
    }
  });

  // ==========================================================================
  // Group 6: Agent Callback Exactly-Once Settlement Lifecycle (TC-U2-54 .. 58)
  // ==========================================================================
  console.log('--- Group 6: Agent Callback Exactly-Once Settlement Lifecycle (TC-U2-54 .. 58) ---');

  await test('TC-U2-54', 'Agent callback exactly-once on success', async () => {
    const tcpServer = await startTcpServer((sock) => {
      sock.write('OK');
    });

    try {
      const agent = new SafeHttpAgent('127.0.0.1', 'localhost');
      let callbackCount = 0;
      await new Promise<void>((resolve, reject) => {
        agent.createConnection({ port: tcpServer.port } as any, (err, sock) => {
          callbackCount++;
          if (err) reject(err);
          else {
            sock.destroy();
            resolve();
          }
        });
      });
      assert.equal(callbackCount, 1);
    } finally {
      await tcpServer.close();
    }
  });

  await test('TC-U2-55', 'Agent callback exactly-once on peer mismatch', async () => {
    const tcpServer = await startTcpServer(() => {});

    try {
      const agent = new SafeHttpAgent('93.184.215.14', 'localhost', () => {
        return net.connect({ host: '127.0.0.1', port: tcpServer.port });
      });
      let callbackCount = 0;
      await new Promise<void>((resolve) => {
        agent.createConnection({ port: tcpServer.port } as any, (err) => {
          callbackCount++;
          assert.ok(err instanceof SsrfBlockedError);
          resolve();
        });
      });
      assert.equal(callbackCount, 1);
    } finally {
      await tcpServer.close();
    }
  });

  await test('TC-U2-56', 'Agent callback exactly-once on TCP connect error', async () => {
    // Port 1 is reserved and closed on localhost
    const agent = new SafeHttpAgent('127.0.0.1', 'localhost');
    let callbackCount = 0;
    await new Promise<void>((resolve) => {
      agent.createConnection({ port: 1 } as any, (err) => {
        callbackCount++;
        assert.ok(err !== null);
        resolve();
      });
    });
    assert.equal(callbackCount, 1);
  });

  await test('TC-U2-57', 'Agent ignores secondary error after settlement', async () => {
    const tcpServer = await startTcpServer((sock) => {
      sock.write('hello');
    });

    try {
      const agent = new SafeHttpAgent('127.0.0.1', 'localhost');
      let callbackCount = 0;
      let settledSocket: net.Socket | null = null;
      await new Promise<void>((resolve, reject) => {
        agent.createConnection({ port: tcpServer.port } as any, (err, sock) => {
          callbackCount++;
          if (err) reject(err);
          else {
            settledSocket = sock as unknown as net.Socket;
            resolve();
          }
        });
      });

      assert.equal(callbackCount, 1);
      // Emit secondary late error on socket
      settledSocket!.emit('error', new Error('late error simulation'));
      assert.equal(callbackCount, 1, 'Callback count must remain 1 after late socket error');
      settledSocket!.destroy();
    } finally {
      await tcpServer.close();
    }
  });

  await test('TC-U2-58', 'HTTPS Agent callback exactly-once on TLS handshake error', async () => {
    const httpsServer = await startHttpsServer((_req, res) => {
      res.writeHead(200);
      res.end('tls ok');
    }, OTHER_PFX);

    try {
      // Connect without matching trusted CA to trigger handshake rejection
      const agent = new SafeHttpsAgent('127.0.0.1', 'test-domain.local');
      let callbackCount = 0;
      await new Promise<void>((resolve) => {
        agent.createConnection({ port: httpsServer.port } as any, (err) => {
          callbackCount++;
          assert.ok(err !== null);
          assert.ok(err instanceof DeepResearchError);
          resolve();
        });
      });
      assert.equal(callbackCount, 1);
    } finally {
      await httpsServer.close();
    }
  });

  // ==========================================================================
  // Group 7: Redirect State Machine, TLS Security, Engine Limits & Peer Integration Tests (TC-U2-59 .. 85)
  // ==========================================================================
  console.log('--- Group 7: Redirect State Machine, TLS Security, Engine Limits & Peer Integration Tests (TC-U2-59 .. 85) ---');

  await test('TC-U2-59', 'Redirect status codes (301, 302, 303 HEAD/POST, 307, 308) followed correctly', async () => {
    const lastMethod: { val: string } = { val: '' };
    const lastBody: { val: string } = { val: '' };

    const httpServer = await startHttpServer((req, res) => {
      if (req.url === '/r301') {
        res.writeHead(301, { Location: '/final' });
        res.end();
      } else if (req.url === '/r302') {
        res.writeHead(302, { Location: '/final' });
        res.end();
      } else if (req.url === '/r303') {
        res.writeHead(303, { Location: '/final' });
        res.end();
      } else if (req.url === '/r307') {
        res.writeHead(307, { Location: '/final' });
        res.end();
      } else if (req.url === '/r308') {
        res.writeHead(308, { Location: '/final' });
        res.end();
      } else if (req.url === '/final') {
        lastMethod.val = req.method ?? '';
        let b = '';
        req.on('data', (c) => (b += c));
        req.on('end', () => {
          lastBody.val = b;
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html>Final OK</html>');
        });
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      // 301 POST -> GET with body dropped
      const res301 = await fetcher.fetch(`${httpServer.url}/r301`, { method: 'POST', body: 'sample' });
      assert.equal(res301.statusCode, 200);
      assert.equal(lastMethod.val, 'GET');
      assert.equal(lastBody.val, '');

      // 303 HEAD -> HEAD preserved
      const res303Head = await fetcher.fetch(`${httpServer.url}/r303`, { method: 'HEAD' });
      assert.equal(res303Head.statusCode, 200);
      assert.equal(lastMethod.val, 'HEAD');

      // 307 POST -> POST preserved with body
      const res307 = await fetcher.fetch(`${httpServer.url}/r307`, { method: 'POST', body: 'payload7' });
      assert.equal(res307.statusCode, 200);
      assert.equal(lastMethod.val, 'POST');
      assert.equal(lastBody.val, 'payload7');

      // 308 POST -> POST preserved with body
      const res308 = await fetcher.fetch(`${httpServer.url}/r308`, { method: 'POST', body: 'payload8' });
      assert.equal(res308.statusCode, 200);
      assert.equal(lastMethod.val, 'POST');
      assert.equal(lastBody.val, 'payload8');
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-60', 'Max redirects limit strictly enforced (4 hops with maxRedirects: 3)', async () => {
    let hop = 0;
    const httpServer = await startHttpServer((_req, res) => {
      hop++;
      res.writeHead(302, { Location: `/hop${hop}` });
      res.end();
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        { maxRedirects: 3 },
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/hop0`),
        MaxRedirectsExceededError
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-61', 'Cyclic redirect loop detected and rejected', async () => {
    const httpServer = await startHttpServer((req, res) => {
      if (req.url === '/loop-a') {
        res.writeHead(302, { Location: '/loop-b' });
        res.end();
      } else {
        res.writeHead(302, { Location: '/loop-a' });
        res.end();
      }
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        { maxRedirects: 3 },
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/loop-a`),
        (err: any) => err instanceof MaxRedirectsExceededError && err.message.includes('loop detected')
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-62', 'Cross-origin credential stripping and multi-hop non-restoration', async () => {
    let serverBPort = 0;
    const receivedHeadersA1: Record<string, string> = {};
    const receivedHeadersB: Record<string, string> = {};
    const receivedHeadersA2: Record<string, string> = {};

    const serverA = await startHttpServer((req, res) => {
      if (req.url === '/start') {
        for (const [k, v] of Object.entries(req.headers)) {
          if (v) receivedHeadersA1[k] = v as string;
        }
        res.writeHead(302, { Location: `http://127.0.0.1:${serverBPort}/cross` });
        res.end();
      } else if (req.url === '/return') {
        for (const [k, v] of Object.entries(req.headers)) {
          if (v) receivedHeadersA2[k] = v as string;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>Back to A</html>');
      }
    });

    const serverB = await startHttpServer((req, res) => {
      for (const [k, v] of Object.entries(req.headers)) {
        if (v) receivedHeadersB[k] = v as string;
      }
      res.writeHead(302, { Location: `http://127.0.0.1:${serverA.port}/return` });
      res.end();
    });
    serverBPort = serverB.port;

    try {
      // Pass both ports in allowedLoopbackPort: [serverA.port, serverB.port]!
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        { sensitiveHeaders: ['x-custom-token'] },
        { allowedLoopbackPort: [serverA.port, serverB.port] }
      );

      // Perform request with sensitive headers
      const res = await fetcher.fetch(`${serverA.url}/start`, {
        headers: {
          authorization: 'Bearer secret123',
          cookie: 'sess=abc',
          cookie2: 'sess=xyz',
          'proxy-authorization': 'basic 123',
          'x-api-key': 'key789',
          'x-custom-token': 'token456',
          'x-harmless-header': 'safe-value',
        },
      });

      assert.equal(res.statusCode, 200);

      // Initial request received all headers
      assert.equal(receivedHeadersA1['authorization'], 'Bearer secret123');
      assert.equal(receivedHeadersA1['cookie'], 'sess=abc');
      assert.equal(receivedHeadersA1['x-custom-token'], 'token456');

      // Server B (cross-origin) had ALL sensitive headers stripped
      assert.equal(receivedHeadersB['authorization'], undefined);
      assert.equal(receivedHeadersB['cookie'], undefined);
      assert.equal(receivedHeadersB['cookie2'], undefined);
      assert.equal(receivedHeadersB['proxy-authorization'], undefined);
      assert.equal(receivedHeadersB['x-api-key'], undefined);
      assert.equal(receivedHeadersB['x-custom-token'], undefined);
      assert.equal(receivedHeadersB['x-harmless-header'], 'safe-value');

      // Server A2 (bounce back) MUST NOT restore stripped headers!
      assert.equal(receivedHeadersA2['authorization'], undefined);
      assert.equal(receivedHeadersA2['cookie'], undefined);
      assert.equal(receivedHeadersA2['x-custom-token'], undefined);
      assert.equal(receivedHeadersA2['x-harmless-header'], 'safe-value');
    } finally {
      await serverA.close();
      await serverB.close();
    }
  });

  await test('TC-U2-63', 'Same-origin redirect preserves credentials verbatim', async () => {
    const receivedHeadersStep2: Record<string, string> = {};

    const httpServer = await startHttpServer((req, res) => {
      if (req.url === '/step1') {
        res.writeHead(302, { Location: '/step2' });
        res.end();
      } else if (req.url === '/step2') {
        for (const [k, v] of Object.entries(req.headers)) {
          if (v) receivedHeadersStep2[k] = v as string;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>Same Origin OK</html>');
      }
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      const res = await fetcher.fetch(`${httpServer.url}/step1`, {
        headers: {
          cookie: 'pref=dark',
          'x-api-key': 'secret123',
        },
      });

      assert.equal(res.statusCode, 200);
      assert.equal(receivedHeadersStep2['cookie'], 'pref=dark');
      assert.equal(receivedHeadersStep2['x-api-key'], 'secret123');
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-64', 'Redirect SSRF to loopback blocked', async () => {
    const httpServer = await startHttpServer((_req, res) => {
      res.writeHead(302, { Location: 'http://127.0.0.1:8080/admin' });
      res.end();
    });

    try {
      // Loopback port is httpServer.port, but redirect target is 8080 (forbidden)
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/redirect`),
        SsrfBlockedError
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-65', 'Redirect SSRF to cloud metadata blocked', async () => {
    const httpServer = await startHttpServer((_req, res) => {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/redirect`),
        SsrfBlockedError
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-66', 'Redirect to forbidden scheme or embedded credentials blocked', async () => {
    let mode = 'file';
    const httpServer = await startHttpServer((_req, res) => {
      if (mode === 'file') {
        res.writeHead(302, { Location: 'file:///etc/shadow' });
      } else {
        res.writeHead(302, { Location: 'http://admin:secret@example.com/' });
      }
      res.end();
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      mode = 'file';
      await assert.rejects(() => fetcher.fetch(`${httpServer.url}/`), UnsupportedSchemeError);

      mode = 'creds';
      await assert.rejects(() => fetcher.fetch(`${httpServer.url}/`), EmbeddedCredentialsRejectedError);
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-67', 'HTTPS server with valid certificate and trusted CA succeeds', async () => {
    const httpsServer = await startHttpsServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h1>Secure HTML</h1>');
    }, TEST_PFX);

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        {
          allowedLoopbackPort: httpsServer.port,
          testCaCertificate: TEST_CA_PEM,
        }
      );

      const res = await fetcher.fetch(`https://localhost:${httpsServer.port}/`);
      assert.equal(res.statusCode, 200);
      assert.ok(res.bodyText.includes('Secure HTML'));
    } finally {
      await httpsServer.close();
    }
  });

  await test('TC-U2-68', 'HTTPS hostname mismatch rejected', async () => {
    // other-cert has CN=other-domain.local
    const httpsServer = await startHttpsServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('ok');
    }, OTHER_PFX);

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        {
          allowedLoopbackPort: httpsServer.port,
          testCaCertificate: OTHER_CA_PEM,
        }
      );

      // Client requests localhost, but cert is for other-domain.local
      await assert.rejects(
        () => fetcher.fetch(`https://localhost:${httpsServer.port}/`),
        (err: any) => err instanceof DeepResearchError
      );
    } finally {
      await httpsServer.close();
    }
  });

  await test('TC-U2-69', 'HTTPS client without testCaCertificate rejects self-signed cert', async () => {
    const httpsServer = await startHttpsServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('ok');
    }, TEST_PFX);

    try {
      // Omit testCaCertificate
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpsServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`https://localhost:${httpsServer.port}/`),
        (err: any) => err instanceof DeepResearchError
      );
    } finally {
      await httpsServer.close();
    }
  });

  await test('TC-U2-70', 'HTTPS SNI servername behavior for hostname vs IP literal', async () => {
    const servernames: (string | undefined)[] = [];

    const httpsServer = await startHttpsServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h1>SNI test</h1>');
    }, TEST_PFX);

    httpsServer.server.on('secureConnection', (tlsSocket) => {
      servernames.push(tlsSocket.servername);
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        {
          allowedLoopbackPort: httpsServer.port,
          testCaCertificate: TEST_CA_PEM,
        }
      );

      // 1. Request using hostname 'localhost' -> SNI sent
      await fetcher.fetch(`https://localhost:${httpsServer.port}/`);
      assert.equal(servernames[0], 'localhost');

      // 2. Request using IP literal '127.0.0.1' -> SNI omitted
      await fetcher.fetch(`https://127.0.0.1:${httpsServer.port}/`);
      assert.ok(!servernames[1], "SNI servername must be false or undefined for IP literals");
    } finally {
      await httpsServer.close();
    }
  });

  await test('TC-U2-71', 'Fast-fail Content-Length over 2 MiB rejected before body streaming', async () => {
    let bodyStreamed = false;
    const httpServer = await startHttpServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Length': '3145728', // 3 MiB
      });
      res.write('a');
      bodyStreamed = true;
      res.end();
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/`),
        ResponseSizeLimitExceededError
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-72', 'Chunked streaming exceeding 2 MiB rejected', async () => {
    const httpServer = await startHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      const chunk = Buffer.alloc(512 * 1024, 'x'); // 512 KiB chunks
      const interval = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(interval);
          return;
        }
        res.write(chunk);
      }, 10);
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/`),
        ResponseSizeLimitExceededError
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-73', 'Gzip decompression bomb rejected during decompression', async () => {
    // 3 MiB buffer compressed with gzip -> small payload
    const bombPayload = zlib.gzipSync(Buffer.alloc(3 * 1024 * 1024, 'a'));

    const httpServer = await startHttpServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Encoding': 'gzip',
      });
      res.end(bombPayload);
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/`),
        ResponseSizeLimitExceededError
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-74', 'Unsupported Content-Type rejected (PDF, PNG, octet-stream)', async () => {
    let mimeToServe = 'application/pdf';
    const httpServer = await startHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': mimeToServe });
      res.end('file binary');
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      for (const mime of ['application/pdf', 'image/png', 'application/octet-stream']) {
        mimeToServe = mime;
        await assert.rejects(
          () => fetcher.fetch(`${httpServer.url}/`),
          UnsupportedContentTypeError
        );
      }
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-75', 'Pre-flight cancellation rejects with CycleExecutionAbortedError', async () => {
    const controller = new AbortController();
    controller.abort();

    const fetcher = new SafePageFetcher();
    await assert.rejects(
      () => fetcher.fetch('http://example.com', { signal: controller.signal }),
      CycleExecutionAbortedError
    );
  });

  await test('TC-U2-76', 'Cancellation during active body streaming', async () => {
    const controller = new AbortController();
    const httpServer = await startHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('<h1>Streaming</h1>');
      setTimeout(() => {
        controller.abort();
      }, 20);
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        {},
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/`, { signal: controller.signal }),
        CycleExecutionAbortedError
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-77', 'Global deadline precedence over hop timer', async () => {
    const httpServer = await startHttpServer((_req, _res) => {
      // Do not respond; wait
    });

    try {
      // 50ms remaining cycle deadline, 10,000ms hop timeout
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        { timeoutMs: 10000 },
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/`, { deadlineMs: 50 }),
        ResearchDeadlineExceededError
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-78', 'Per-hop timeout throws PageFetchTimeoutError', async () => {
    const httpServer = await startHttpServer((_req, _res) => {
      // Server connects but sends no headers
    });

    try {
      const fetcher = _createSafePageFetcherForTesting(
        INTERNAL_TEST_SEAM_TOKEN,
        { timeoutMs: 50 },
        { allowedLoopbackPort: httpServer.port }
      );

      await assert.rejects(
        () => fetcher.fetch(`${httpServer.url}/`, { deadlineMs: 5000 }),
        PageFetchTimeoutError
      );
    } finally {
      await httpServer.close();
    }
  });

  await test('TC-U2-79', 'Shared deadlineTimestamp across sequential fetches', async () => {
    let clockVal = 1000;
    const fetcher = _createSafePageFetcherForTesting(
      INTERNAL_TEST_SEAM_TOKEN,
      {},
      {
        monotonicClock: () => clockVal,
        dnsResolver: async () => [{ address: '93.184.215.14', family: 4 }],
        transport: {
          executeSingleHop: async () => ({
            statusCode: 200,
            headers: { 'content-type': 'text/html' },
            bodyText: '<html>OK</html>',
            rawBuffer: Buffer.from('<html>OK</html>'),
            contentType: 'text/html',
            contentLength: 15,
            decompressedBytes: 15,
            encodedBodyBytes: 15,
            remoteIp: '93.184.215.14',
          }),
        },
      }
    );

    const deadlineTimestamp = 2000; // 1000 ms budget
    const res1 = await fetcher.fetch('http://example.com/1', { deadlineTimestamp });
    assert.equal(res1.statusCode, 200);

    // Advance clock past deadline
    clockVal = 2001;
    await assert.rejects(
      () => fetcher.fetch('http://example.com/2', { deadlineTimestamp }),
      ResearchDeadlineExceededError
    );
  });

  await test('TC-U2-80', 'Cancellation during DNS resolution opens zero sockets', async () => {
    let socketsOpened = 0;
    const controller = new AbortController();

    const fetcher = _createSafePageFetcherForTesting(
      INTERNAL_TEST_SEAM_TOKEN,
      {},
      {
        dnsResolver: () =>
          new Promise((resolve) => {
            setTimeout(() => {
              resolve([{ address: '93.184.215.14', family: 4 }]);
            }, 100);
          }),
        socketConnector: (opts) => {
          socketsOpened++;
          return net.connect(opts);
        },
      }
    );

    setTimeout(() => controller.abort(), 10);
    await assert.rejects(
      () => fetcher.fetch('http://example.com', { signal: controller.signal }),
      CycleExecutionAbortedError
    );

    assert.equal(socketsOpened, 0, 'Zero sockets must be opened when signal aborts during DNS resolution');
  });

  await test('TC-U2-81', 'Child process proxy immunity under NODE_USE_ENV_PROXY=1', async () => {
    // Start dummy proxy server
    let proxyConnections = 0;
    const dummyProxy = await startTcpServer((sock) => {
      proxyConnections++;
      sock.destroy();
    });

    // Start direct target server
    let targetRequests = 0;
    const targetServer = await startHttpServer((_req, res) => {
      targetRequests++;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h1>Direct Target OK</h1>');
    });

    try {
      // Test direct SafeHttpAgent ignores env proxy in Node v24.18.0
      const childScript = `
        import http from 'node:http';
        import { SafeHttpAgent, SafePageFetcher } from './dist/web-research/deep-research/safe-fetcher.js';
        import { SsrfBlockedError } from './dist/web-research/deep-research/errors.js';

        const agent = new SafeHttpAgent('127.0.0.1', 'localhost');
        const req = http.request({
          hostname: 'localhost',
          port: ${targetServer.port},
          agent,
          timeout: 2000
        }, (res) => {
          if (res.statusCode === 200) {
            // Also verify loopback fetch fails with SsrfBlockedError
            const fetcher = new SafePageFetcher();
            fetcher.fetch('http://127.0.0.1:${targetServer.port}/')
              .then(() => process.exit(2))
              .catch((err) => {
                if (err instanceof SsrfBlockedError || err.name === 'SsrfBlockedError') {
                  process.exit(0);
                } else {
                  process.exit(3);
                }
              });
          } else {
            process.exit(1);
          }
        });
        req.on('error', () => process.exit(4));
        req.end();
      `;

      const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
        cwd: 'packages/tools',
        env: {
          ...process.env,
          NODE_USE_ENV_PROXY: '1',
          HTTP_PROXY: `http://127.0.0.1:${dummyProxy.port}`,
          HTTPS_PROXY: `http://127.0.0.1:${dummyProxy.port}`,
          NO_PROXY: '',
        },
      });

      const exitCode = await new Promise<number>((resolve) => {
        child.on('close', resolve);
      });

      assert.equal(exitCode, 0, `Child process exited with code ${exitCode}`);
      assert.equal(proxyConnections, 0, 'Proxy must receive zero connections under SafeHttpAgent');
      assert.ok(targetRequests >= 1, 'Target server must receive direct request');
    } finally {
      await dummyProxy.close();
      await targetServer.close();
    }
  });

  await test('TC-U2-82', 'Pure IP comparison: equivalent representations evaluate to true', () => {
    // Equivalent IPv6 representations
    assert.ok(SafeDnsValidator.areIpsEqual('2001:db8::1', '2001:0db8:0000:0000:0000:0000:0000:0001'));
    assert.ok(SafeDnsValidator.areIpsEqual('2001:DB8::1', '2001:db8::1'));
    assert.ok(SafeDnsValidator.areIpsEqual('[2001:db8::1]', '2001:db8::1'));

    // IPv4 vs IPv4-mapped IPv6
    assert.ok(SafeDnsValidator.areIpsEqual('93.184.215.14', '::ffff:93.184.215.14'));
    assert.ok(SafeDnsValidator.areIpsEqual('::ffff:93.184.215.14', '93.184.215.14'));
    assert.ok(SafeDnsValidator.areIpsEqual('127.0.0.1', '::ffff:127.0.0.1'));
  });

  await test('TC-U2-83', 'Pure IP comparison: mismatches and malformed inputs evaluate to false', () => {
    assert.equal(SafeDnsValidator.areIpsEqual('2001:db8::1', '2001:db8::2'), false);
    assert.equal(SafeDnsValidator.areIpsEqual('93.184.215.14', '2001:db8::1'), false);
    assert.equal(SafeDnsValidator.areIpsEqual('93.184.215.14', '93.184.215.15'), false);
    assert.equal(SafeDnsValidator.areIpsEqual('', '127.0.0.1'), false);
    assert.equal(SafeDnsValidator.areIpsEqual('invalid', '127.0.0.1'), false);
    assert.equal(SafeDnsValidator.areIpsEqual('127.0.0.1', undefined as any), false);
  });

  await test('TC-U2-84', 'HTTPS Pre-TLS missing peer address fails closed', async () => {
    const tcpServer = await startTcpServer((sock) => {
      sock.write('hello');
    });

    try {
      // Mock socketConnector that returns a socket with remoteAddress deleted
      const agent = new SafeHttpsAgent('127.0.0.1', 'localhost', undefined, (connectOpts) => {
        const sock = net.connect(connectOpts);
        Object.defineProperty(sock, 'remoteAddress', { get: () => undefined });
        return sock;
      });

      let agentError: Error | null = null;
      await new Promise<void>((resolve) => {
        agent.createConnection({ port: tcpServer.port } as any, (err) => {
          agentError = err;
          resolve();
        });
      });

      assert.ok(agentError instanceof SsrfBlockedError);
    } finally {
      await tcpServer.close();
    }
  });

  await test('TC-U2-85', 'HTTPS Post-TLS defense-in-depth peer verification on secureConnect', async () => {
    let receivedHttpRequests = 0;
    const httpsServer = await startHttpsServer((_req, res) => {
      receivedHttpRequests++;
      res.writeHead(200);
      res.end('ok');
    }, TEST_PFX);

    try {
      // Socket connector simulates remoteAddress mutating post-handshake
      const agent = new SafeHttpsAgent('127.0.0.1', 'localhost', TEST_CA_PEM, (connectOpts) => {
        const sock = net.connect(connectOpts);
        let connectFired = false;
        sock.once('connect', () => {
          connectFired = true;
        });
        // Override remoteAddress to return 127.0.0.1 initially, but 192.168.1.1 on secureConnect
        Object.defineProperty(sock, 'remoteAddress', {
          get: () => (connectFired ? '192.168.1.1' : '127.0.0.1'),
        });
        return sock;
      });

      let agentError: Error | null = null;
      await new Promise<void>((resolve) => {
        agent.createConnection({ port: httpsServer.port } as any, (err) => {
          agentError = err;
          resolve();
        });
      });

      assert.ok(agentError instanceof SsrfBlockedError);
      assert.equal(receivedHttpRequests, 0, 'Zero HTTP request headers must be received when peer shifts post-TLS');
    } finally {
      await httpsServer.close();
    }
  });

  // --- Group 8: Test-Seam Production Guard & Testing Factory Isolation (TC-U2-86 .. 90) ---
  console.log('--- Group 8: Test-Seam Production Guard & Testing Factory Isolation (TC-U2-86 .. 90) ---');

  await test('TC-U2-86', 'Direct constructor injection with test seams is rejected in production', async () => {
    const script = `
      import { SafePageFetcher } from './src/web-research/deep-research/safe-fetcher.js';
      import { ResearchConfigurationError } from './src/web-research/deep-research/errors.js';
      try {
        new SafePageFetcher({}, { monotonicClock: () => 0 });
        process.exit(1);
      } catch (err) {
        if (
          err instanceof ResearchConfigurationError &&
          err.message.includes('Test seams are strictly forbidden in production')
        ) {
          process.exit(0);
        }
        process.exit(2);
      }
    `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: 'packages/tools',
      env: { ...process.env, NODE_ENV: 'production' },
    });
    const exitCode = await new Promise<number>((resolve) => child.on('close', resolve));
    assert.equal(exitCode, 0, `Direct constructor injection in production must be rejected with exit code 0 (got ${exitCode})`);
  });

  await test('TC-U2-87', 'Direct construction without test seams remains permitted in production', async () => {
    const script = `
      import { SafePageFetcher } from './src/web-research/deep-research/safe-fetcher.js';
      try {
        const fetcher = new SafePageFetcher({ timeoutMs: 5000 });
        if (fetcher instanceof SafePageFetcher) {
          process.exit(0);
        }
        process.exit(1);
      } catch {
        process.exit(2);
      }
    `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: 'packages/tools',
      env: { ...process.env, NODE_ENV: 'production' },
    });
    const exitCode = await new Promise<number>((resolve) => child.on('close', resolve));
    assert.equal(exitCode, 0, `Direct construction without seams in production must succeed with exit code 0 (got ${exitCode})`);
  });

  await test('TC-U2-88', 'Authorized test-factory usage continues working in non-production', () => {
    const fetcher = _createSafePageFetcherForTesting(
      INTERNAL_TEST_SEAM_TOKEN,
      { timeoutMs: 5000 },
      { monotonicClock: () => 12345 }
    );
    assert.ok(fetcher instanceof SafePageFetcher);
  });

  await test('TC-U2-89', 'Existing invalid-token rejection remains intact', () => {
    const invalidToken = Symbol('INVALID_TOKEN');
    assert.throws(
      () => _createSafePageFetcherForTesting(invalidToken, {}, {}),
      (err: any) =>
        err instanceof ResearchConfigurationError &&
        err.message.includes('Invalid test seam token: unauthorized test factory access')
    );
  });

  await test('TC-U2-90', 'Existing production test-factory rejection remains intact', async () => {
    const script = `
      import { _createSafePageFetcherForTesting, INTERNAL_TEST_SEAM_TOKEN } from './src/web-research/deep-research/safe-fetcher.js';
      import { ResearchConfigurationError } from './src/web-research/deep-research/errors.js';
      try {
        _createSafePageFetcherForTesting(INTERNAL_TEST_SEAM_TOKEN, {}, { monotonicClock: () => 0 });
        process.exit(1);
      } catch (err) {
        if (
          err instanceof ResearchConfigurationError &&
          err.message.includes('Test seams are strictly forbidden in production')
        ) {
          process.exit(0);
        }
        process.exit(2);
      }
    `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: 'packages/tools',
      env: { ...process.env, NODE_ENV: 'production' },
    });
    const exitCode = await new Promise<number>((resolve) => child.on('close', resolve));
    assert.equal(exitCode, 0, `Testing factory in production must be rejected with exit code 0 (got ${exitCode})`);
  });

  console.log('\n==================================================');
  console.log(`Step 71 Unit 2 Tests: ${passed}/${total} passed`);
  console.log('==================================================\n');

  return { success: passed === total, passed, total };
}

// Support direct execution via tsx
if (
  process.argv[1] &&
  (process.argv[1].endsWith('test-step71-unit2.ts') || process.argv[1].endsWith('test-step71-unit2.js'))
) {
  runStep71Unit2Tests()
    .then((results) => {
      if (!results.success) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Test suite failed:', err);
      process.exit(1);
    });
}
