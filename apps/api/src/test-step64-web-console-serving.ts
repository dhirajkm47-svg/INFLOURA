import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { ApiKeyAuthenticator } from './security/index.js';
import { validateStaticPath } from './plugins/web-console.js';

export interface Step64WebConsoleResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
}

export async function runStep64WebConsoleServingTests(): Promise<Step64WebConsoleResult> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-step64-web-'));
  const mockClientDir = path.join(tempDir, 'mock-client');
  const mockAssetsDir = path.join(mockClientDir, 'assets');
  const outsideFile = path.join(tempDir, 'outside-secret.txt');

  let testsPassed = 0;
  const totalTests = 20;

  console.log('\nRunning Step 64: Production Web Console Serving Suite...\n');

  try {
    // 1. Setup isolated test fixtures
    await fs.mkdir(mockAssetsDir, { recursive: true });
    await fs.writeFile(
      path.join(mockClientDir, 'index.html'),
      '<!DOCTYPE html><html><head><title>INFLOURA Test Console</title></head><body><div id="root">Mock Root</div></body></html>',
      'utf8'
    );
    await fs.writeFile(
      path.join(mockAssetsDir, 'index-abc12345.js'),
      'console.log("infloura bundle active");',
      'utf8'
    );
    await fs.writeFile(
      path.join(mockAssetsDir, 'index-abc12345.css'),
      'body { background: #000; }',
      'utf8'
    );
    await fs.writeFile(
      path.join(mockAssetsDir, 'logo.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>',
      'utf8'
    );
    await fs.writeFile(
      outsideFile,
      'SECRET_KEY=super_secret_value',
      'utf8'
    );
    await fs.writeFile(
      path.join(mockClientDir, 'app.d.ts'),
      'export declare const test = 1;',
      'utf8'
    );
    await fs.writeFile(
      path.join(mockClientDir, 'app.js.map'),
      '{"version":3,"file":"app.js","sources":[],"mappings":""}',
      'utf8'
    );
    await fs.writeFile(
      path.join(mockClientDir, '.env'),
      'SECRET=leak',
      'utf8'
    );

    const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(dbInstance);
    const context = createApplicationContext({ dbInstance });
    const authenticator = new ApiKeyAuthenticator();

    const app = await buildServer({
      config: {
        NODE_ENV: 'test',
        PORT: 0,
        HOST: '127.0.0.1',
        INFLOURA_DB_PATH: ':memory:',
        LOG_LEVEL: 'silent',
      },
      context,
      authenticator,
      autoInitSchema: false,
      webStaticDir: mockClientDir,
    });

    // Scenario 1: Production Root URL Redirect
    {
      const res = await app.inject({ method: 'GET', url: '/' });
      assert.equal(res.statusCode, 302, 'Root GET / must return 302 redirect');
      assert.equal(res.headers.location, '/ui/', 'Root GET / must redirect to /ui/');
      testsPassed += 1;
      console.log('  [PASS] 1. Production Root URL Redirect');
    }

    // Scenario 2: UI Missing Trailing Slash Redirect
    {
      const res = await app.inject({ method: 'GET', url: '/ui' });
      assert.equal(res.statusCode, 302, 'GET /ui must return 302 redirect');
      assert.equal(res.headers.location, '/ui/', 'GET /ui must redirect to /ui/');
      testsPassed += 1;
      console.log('  [PASS] 2. UI Missing Trailing Slash Redirect');
    }

    // Scenario 3: UI Index HTML Serving
    {
      const res = await app.inject({ method: 'GET', url: '/ui/' });
      assert.equal(res.statusCode, 200, 'GET /ui/ must return 200 OK');
      assert.ok(res.headers['content-type']?.includes('text/html'), 'Must serve text/html');
      assert.equal(res.headers['cache-control'], 'no-cache, no-store, must-revalidate');
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['x-frame-options'], 'SAMEORIGIN');
      assert.ok(res.body.includes('INFLOURA Test Console'), 'Must return index.html content');
      testsPassed += 1;
      console.log('  [PASS] 3. UI Index HTML Serving');
    }

    // Scenario 4: UI Static JS Asset Serving
    {
      const res = await app.inject({ method: 'GET', url: '/ui/assets/index-abc12345.js' });
      assert.equal(res.statusCode, 200, 'Must return 200 OK for valid JS asset');
      assert.ok(res.headers['content-type']?.includes('application/javascript'), 'Must serve application/javascript');
      assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.ok(res.body.includes('infloura bundle active'), 'Must return JS body');
      testsPassed += 1;
      console.log('  [PASS] 4. UI Static JS Asset Serving');
    }

    // Scenario 5: UI Static CSS Asset Serving
    {
      const res = await app.inject({ method: 'GET', url: '/ui/assets/index-abc12345.css' });
      assert.equal(res.statusCode, 200, 'Must return 200 OK for valid CSS asset');
      assert.ok(res.headers['content-type']?.includes('text/css'), 'Must serve text/css');
      assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.ok(res.body.includes('background: #000'), 'Must return CSS body');
      testsPassed += 1;
      console.log('  [PASS] 5. UI Static CSS Asset Serving');
    }

    // Scenario 6: UI Static SVG Asset Serving
    {
      const res = await app.inject({ method: 'GET', url: '/ui/assets/logo.svg' });
      assert.equal(res.statusCode, 200, 'Must return 200 OK for valid SVG asset');
      assert.ok(res.headers['content-type']?.includes('image/svg+xml'), 'Must serve image/svg+xml');
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.ok(res.body.includes('<svg'), 'Must return SVG body');
      testsPassed += 1;
      console.log('  [PASS] 6. UI Static SVG Asset Serving');
    }

    // Scenario 7: Client SPA Fallback (Runs Tab)
    {
      const res = await app.inject({ method: 'GET', url: '/ui/runs' });
      assert.equal(res.statusCode, 200, 'Must return 200 OK for /ui/runs deep link');
      assert.ok(res.headers['content-type']?.includes('text/html'), 'Must serve text/html for deep link');
      assert.ok(res.body.includes('INFLOURA Test Console'), 'Must return index.html for SPA fallback');
      testsPassed += 1;
      console.log('  [PASS] 7. Client SPA Fallback (Runs Tab)');
    }

    // Scenario 8: Client SPA Fallback (Approvals Tab)
    {
      const res = await app.inject({ method: 'GET', url: '/ui/approvals' });
      assert.equal(res.statusCode, 200, 'Must return 200 OK for /ui/approvals deep link');
      assert.ok(res.headers['content-type']?.includes('text/html'), 'Must serve text/html');
      assert.ok(res.body.includes('INFLOURA Test Console'), 'Must return index.html');
      testsPassed += 1;
      console.log('  [PASS] 8. Client SPA Fallback (Approvals Tab)');
    }

    // Scenario 9: Client SPA Fallback (Nested Subpath)
    {
      const res = await app.inject({ method: 'GET', url: '/ui/system/settings' });
      assert.equal(res.statusCode, 200, 'Must return 200 OK for nested /ui/system/settings');
      assert.ok(res.headers['content-type']?.includes('text/html'), 'Must serve text/html');
      assert.ok(res.body.includes('INFLOURA Test Console'), 'Must return index.html');
      testsPassed += 1;
      console.log('  [PASS] 9. Client SPA Fallback (Nested Subpath)');
    }

    // Scenario 10: Missing Asset Returns 404 (No SPA Fallback)
    {
      const res = await app.inject({ method: 'GET', url: '/ui/assets/missing-chunk.js' });
      assert.equal(res.statusCode, 404, 'Missing asset chunk must return 404');
      assert.ok(!res.body.includes('INFLOURA Test Console'), 'Must NEVER return index.html for missing asset');
      assert.ok(res.headers['content-type']?.includes('application/json'), 'Must return JSON error');
      testsPassed += 1;
      console.log('  [PASS] 10. Missing Asset Returns 404 (No SPA Fallback)');
    }

    // Scenario 11: Missing File with Known Ext Returns 404
    {
      const res = await app.inject({ method: 'GET', url: '/ui/favicon-missing.ico' });
      assert.equal(res.statusCode, 404, 'Missing file with extension must return 404');
      assert.ok(!res.body.includes('INFLOURA Test Console'), 'Must NEVER return index.html for missing extension file');
      testsPassed += 1;
      console.log('  [PASS] 11. Missing File with Known Ext Returns 404');
    }

    // Scenario 12: Directory Access Rejection
    {
      const res1 = await app.inject({ method: 'GET', url: '/ui/assets' });
      assert.equal(res1.statusCode, 404, 'Directory access without trailing slash must return 404');
      const res2 = await app.inject({ method: 'GET', url: '/ui/assets/' });
      assert.equal(res2.statusCode, 404, 'Directory access with trailing slash must return 404');
      testsPassed += 1;
      console.log('  [PASS] 12. Directory Access Rejection');
    }

    // Scenario 13: Encoded Path Traversal Rejection
    {
      const res = await app.inject({ method: 'GET', url: '/ui/%2e%2e%2fpackage.json' });
      assert.ok(res.statusCode === 400 || res.statusCode === 404, 'Encoded traversal must fail closed');
      assert.ok(!res.body.includes('"name": "infloura"'), 'Must not leak package.json');
      testsPassed += 1;
      console.log('  [PASS] 13. Encoded Path Traversal Rejection');
    }

    // Scenario 14: Router Pre-Normalized Traversal Miss
    {
      const res1 = await app.inject({ method: 'GET', url: '/ui/../package.json' });
      assert.equal(res1.statusCode, 404, 'Pre-normalized /ui/../package.json must return 404');
      const res2 = await app.inject({ method: 'GET', url: '/ui/%2e%2e/package.json' });
      assert.equal(res2.statusCode, 404, 'Decoded /ui/%2e%2e/package.json must return 404');
      testsPassed += 1;
      console.log('  [PASS] 14. Router Pre-Normalized Traversal Miss');
    }

    // Scenario 15: Encoded Backslash Traversal Rejection
    {
      const res = await app.inject({ method: 'GET', url: '/ui/assets%5C..%5Csecret.js' });
      assert.ok(res.statusCode === 400 || res.statusCode === 404, 'Backslash traversal must fail closed');
      assert.ok(!res.body.includes('SECRET_KEY'), 'Must not leak secret file');
      testsPassed += 1;
      console.log('  [PASS] 15. Encoded Backslash Traversal Rejection');
    }

    // Scenario 16: Encoded Null Byte Injection Blocked
    {
      const res = await app.inject({ method: 'GET', url: '/ui/index%00.html' });
      assert.ok(res.statusCode === 400 || res.statusCode === 404, 'Null byte injection must fail closed');
      testsPassed += 1;
      console.log('  [PASS] 16. Encoded Null Byte Injection Blocked');
    }

    // Scenario 17: Disallowed File Extensions Blocked
    {
      const resDts = await app.inject({ method: 'GET', url: '/ui/app.d.ts' });
      assert.equal(resDts.statusCode, 404, 'Must reject .d.ts requests');
      const resMap = await app.inject({ method: 'GET', url: '/ui/app.js.map' });
      assert.equal(resMap.statusCode, 404, 'Must reject .js.map requests');
      const resEnv = await app.inject({ method: 'GET', url: '/ui/.env' });
      assert.equal(resEnv.statusCode, 404, 'Must reject .env requests');
      testsPassed += 1;
      console.log('  [PASS] 17. Disallowed File Extensions Blocked');
    }

    // Scenario 18: Symlink Containment & OS Limitation Handling
    {
      const outsideDir = path.join(tempDir, 'outside-dir');
      const outsideSecretFile = path.join(outsideDir, 'outside-secret.js');
      const siblingDir = path.join(tempDir, 'mock-client_extra');
      const siblingSecretFile = path.join(siblingDir, 'sibling-secret.js');
      const linkedClientDir = path.join(tempDir, 'linked-client');

      await fs.mkdir(outsideDir, { recursive: true });
      await fs.writeFile(outsideSecretFile, 'const SECRET = "outside-data";', 'utf8');
      await fs.mkdir(siblingDir, { recursive: true });
      await fs.writeFile(siblingSecretFile, 'const SIBLING = "sibling-data";', 'utf8');

      // 18.1: Test legitimate asset serving through symlinked / junctioned static root ancestor
      let linkedRootSupported = false;
      try {
        await fs.symlink(mockClientDir, linkedClientDir, 'junction');
        linkedRootSupported = true;
      } catch (err: any) {
        if (err.code === 'EPERM' || err.code === 'ENOTSUP') {
          console.log('    [NOTE] Symlinked root directory creation restricted by host OS (EPERM/ENOTSUP).');
        } else {
          throw err;
        }
      }

      if (linkedRootSupported) {
        const linkedServer = await buildServer({
          config: {
            NODE_ENV: 'test',
            PORT: 0,
            HOST: '127.0.0.1',
            INFLOURA_DB_PATH: ':memory:',
            LOG_LEVEL: 'silent',
          },
          context,
          authenticator,
          autoInitSchema: false,
          webStaticDir: linkedClientDir,
        });

        const resLinkedAsset = await linkedServer.inject({
          method: 'GET',
          url: '/ui/assets/index-abc12345.js',
        });
        assert.equal(resLinkedAsset.statusCode, 200, 'Legitimate asset under symlinked static-root ancestor must be served with 200');
        assert.ok(resLinkedAsset.body.includes('infloura bundle active'));

        const resLinkedIndex = await linkedServer.inject({
          method: 'GET',
          url: '/ui/',
        });
        assert.equal(resLinkedIndex.statusCode, 200, 'UI root under symlinked static-root ancestor must be served with 200');

        await linkedServer.close();
        await fs.unlink(linkedClientDir).catch(() => {});
      }

      // 18.2: Test symlink inside static root pointing outside is rejected
      const outsideDirLink = path.join(mockClientDir, 'outside-dir-link');
      let outsideDirLinkSupported = false;
      try {
        await fs.symlink(outsideDir, outsideDirLink, 'junction');
        outsideDirLinkSupported = true;
      } catch (err: any) {
        if (err.code !== 'EPERM' && err.code !== 'ENOTSUP') {
          throw err;
        }
      }

      if (outsideDirLinkSupported) {
        const resEscape = await app.inject({
          method: 'GET',
          url: '/ui/outside-dir-link/outside-secret.js',
        });
        assert.equal(resEscape.statusCode, 404, 'Symlink escaping staticRoot must be rejected with 404');
        assert.ok(!resEscape.body.includes('outside-data'), 'Must not leak outside symlink content');
        await fs.unlink(outsideDirLink).catch(() => {});
      }

      // 18.3: Test similarly prefixed sibling directory is rejected
      const siblingDirLink = path.join(mockClientDir, 'sibling-dir-link');
      let siblingDirLinkSupported = false;
      try {
        await fs.symlink(siblingDir, siblingDirLink, 'junction');
        siblingDirLinkSupported = true;
      } catch (err: any) {
        if (err.code !== 'EPERM' && err.code !== 'ENOTSUP') {
          throw err;
        }
      }

      if (siblingDirLinkSupported) {
        const resSibling = await app.inject({
          method: 'GET',
          url: '/ui/sibling-dir-link/sibling-secret.js',
        });
        assert.equal(resSibling.statusCode, 404, 'Similarly prefixed sibling directory symlink must be rejected with 404');
        assert.ok(!resSibling.body.includes('sibling-data'), 'Must not leak sibling directory content');
        await fs.unlink(siblingDirLink).catch(() => {});
      }

      // Sibling path traversal check via validator directly
      let siblingThrew = false;
      try {
        await validateStaticPath(mockClientDir, '../mock-client_extra/sibling-secret.js');
      } catch (valErr: any) {
        siblingThrew = true;
        assert.equal(valErr.code, 'PATH_TRAVERSAL_DETECTED', 'Traversal to sibling directory must fail closed');
      }
      assert.equal(siblingThrew, true, 'Validator must reject sibling directory path traversal');

      // 18.4: File-level symlink checks if host OS allows
      const insideFileLink = path.join(mockClientDir, 'internal-file-link.js');
      const outsideFileLink = path.join(mockClientDir, 'outside-file-link.txt');
      let fileSymlinkSupported = false;
      try {
        await fs.symlink(path.join(mockAssetsDir, 'index-abc12345.js'), insideFileLink, 'file');
        await fs.symlink(outsideFile, outsideFileLink, 'file');
        fileSymlinkSupported = true;
      } catch (symlinkErr: any) {
        if (symlinkErr.code === 'EPERM' || symlinkErr.code === 'ENOTSUP') {
          console.log('    [NOTE] File-level symlink creation restricted by host OS (EPERM/ENOTSUP). Directory junction verified end-to-end.');
        } else {
          throw symlinkErr;
        }
      }

      if (fileSymlinkSupported) {
        const resInside = await app.inject({ method: 'GET', url: '/ui/internal-file-link.js' });
        assert.equal(resInside.statusCode, 200, 'Internal file symlink inside staticRoot must be served');

        const resOutside = await app.inject({ method: 'GET', url: '/ui/outside-file-link.txt' });
        assert.equal(resOutside.statusCode, 404, 'External file symlink escaping staticRoot must be rejected with 404');
        assert.ok(!resOutside.body.includes('SECRET_KEY'), 'Must not leak external symlink content');

        await fs.unlink(insideFileLink).catch(() => {});
        await fs.unlink(outsideFileLink).catch(() => {});
      }

      testsPassed += 1;
      console.log('  [PASS] 18. Symlink Containment & OS Limitation Handling');
    }

    // Scenario 19: Verified Health & API Route Isolation
    {
      const resRootHealth = await app.inject({ method: 'GET', url: '/health' });
      assert.equal(resRootHealth.statusCode, 200, 'GET /health must return 200 OK');
      assert.ok(resRootHealth.headers['content-type']?.includes('application/json'));
      assert.equal(JSON.parse(resRootHealth.body).status, 'ok');

      const resRootReadiness = await app.inject({ method: 'GET', url: '/health/readiness' });
      assert.ok([200, 503].includes(resRootReadiness.statusCode), 'GET /health/readiness must return 200 or 503');
      assert.ok(resRootReadiness.headers['content-type']?.includes('application/json'));
      assert.ok(JSON.parse(resRootReadiness.body).checks, 'Readiness response must contain checks');

      const resV1Health = await app.inject({ method: 'GET', url: '/v1/health' });
      assert.equal(resV1Health.statusCode, 200, 'GET /v1/health must return 200 OK');
      assert.ok(resV1Health.headers['content-type']?.includes('application/json'));

      const resV1Readiness = await app.inject({ method: 'GET', url: '/v1/health/readiness' });
      assert.ok([200, 503].includes(resV1Readiness.statusCode), 'GET /v1/health/readiness must return 200 or 503');
      assert.ok(resV1Readiness.headers['content-type']?.includes('application/json'));

      const resV1Invalid = await app.inject({ method: 'GET', url: '/v1/non-existent-api-route' });
      assert.equal(resV1Invalid.statusCode, 404, 'Unmapped API route must return 404 JSON');
      assert.ok(resV1Invalid.headers['content-type']?.includes('application/json'), 'API 404 must return JSON, never HTML');
      assert.ok(!resV1Invalid.body.includes('INFLOURA Test Console'), 'API 404 must not return index.html');

      testsPassed += 1;
      console.log('  [PASS] 19. Verified Health & API Route Isolation');
    }

    // Scenario 20: Graceful Behavior on Missing Build Directory
    {
      const missingDir = path.join(tempDir, 'non-existent-static-dir');
      const headlessApp = await buildServer({
        config: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: ':memory:',
          LOG_LEVEL: 'silent',
        },
        context,
        authenticator,
        autoInitSchema: false,
        webStaticDir: missingDir,
      });

      const resUI = await headlessApp.inject({ method: 'GET', url: '/ui/' });
      assert.equal(resUI.statusCode, 404, 'Missing build directory must return 404');
      const bodyUI = JSON.parse(resUI.body);
      assert.equal(bodyUI.error?.code, 'WEB_CONSOLE_NOT_BUILT', 'Must return WEB_CONSOLE_NOT_BUILT code');

      const resHealth = await headlessApp.inject({ method: 'GET', url: '/health' });
      assert.equal(resHealth.statusCode, 200, 'Process liveness must remain 200 even if console is not built');

      await headlessApp.close();
      testsPassed += 1;
      console.log('  [PASS] 20. Graceful Behavior on Missing Build Directory');
    }

    await app.close();
    dbInstance.close();

    console.log(`\nStep 64 Web Console Tests Passed: ${testsPassed}/${totalTests} tests passing (100%)\n`);
    return { success: true, testsPassed, totalTests };
  } finally {
    // Guaranteed cleanup of temporary test fixtures
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1]?.endsWith('test-step64-web-console-serving.ts') || process.argv[1]?.endsWith('test-step64-web-console-serving.js')) {
  runStep64WebConsoleServingTests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
