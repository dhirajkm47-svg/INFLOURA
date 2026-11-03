import { HttpInstaFlowClient } from './http-client.js';

/**
 * Opt-In Live Smoke Test for Real InstaFlow API Integration.
 * Executes live probes ONLY if INFLOURA_INSTAFLOW_PROVIDER=http and INFLOURA_INSTAFLOW_BASE_URL is configured.
 * Never leaks or prints credentials/secrets.
 */
export async function runLiveInstaFlowSmokeTest(): Promise<{
  executed: boolean;
  success: boolean;
  message: string;
  apiVersion?: string | undefined;
}> {
  const providerType = process.env.INFLOURA_INSTAFLOW_PROVIDER;
  const baseUrl = process.env.INFLOURA_INSTAFLOW_BASE_URL;
  const apiKey = process.env.INFLOURA_INSTAFLOW_API_KEY;

  if (providerType !== 'http' || !baseUrl || baseUrl.trim().length === 0) {
    console.log(
      '[SKIP] Live InstaFlow smoke test skipped: INFLOURA_INSTAFLOW_PROVIDER is not "http" or INFLOURA_INSTAFLOW_BASE_URL is not set.'
    );
    return {
      executed: false,
      success: true,
      message: 'Skipped: InstaFlow HTTP provider not configured for live testing.',
    };
  }

  console.log(`[LIVE TEST] InstaFlow HTTP provider detected (${baseUrl}). Executing live probe...`);

  const client = new HttpInstaFlowClient({
    baseUrl: baseUrl.trim(),
    apiKey: apiKey?.trim(),
    timeoutMs: 10000,
    maxRetries: 1,
  });

  try {
    const health = await client.checkHealth();
    const productInfo = await client.getProductInfo();

    console.log('Live InstaFlow Smoke Test PASSED:', {
      status: health.status,
      apiVersion: health.apiVersion,
      productName: productInfo.productName,
      capabilitiesCount: productInfo.capabilities.length,
      supportedChannels: productInfo.supportedChannels,
    });

    return {
      executed: true,
      success: true,
      message: `Live InstaFlow connection succeeded (v${health.apiVersion}).`,
      apiVersion: health.apiVersion,
    };
  } catch (err: any) {
    console.error('Live InstaFlow Smoke Test FAILED:', err.message);
    return {
      executed: true,
      success: false,
      message: `Live InstaFlow probe failed: ${err.message}`,
    };
  }
}

// Self-executing runner when executed directly
if (
  process.argv[1]?.endsWith('test-live-client.ts') ||
  process.argv[1]?.endsWith('test-live-client.js')
) {
  runLiveInstaFlowSmokeTest().then((res) => {
    if (!res.success) {
      process.exit(1);
    }
  });
}
