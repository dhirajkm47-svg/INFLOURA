import { startUnifiedProductionDaemon } from './launcher.js';

export * from './config/index.js';
export * from './server.js';
export * from './launcher.js';
export * from './plugins/container.js';

// Default production entry point starts the Unified Daemon (Fastify API + Scheduler + Workers + Heartbeat)
if (process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js')) {
  startUnifiedProductionDaemon().catch((err) => {
    console.error('[INFLOURA] Fatal error starting unified daemon:', err);
    process.exit(1);
  });
}

