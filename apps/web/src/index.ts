import { APP_NAME, INFLOURA_VERSION } from '@infloura/shared';

export const WEB_INFO = {
  name: `${APP_NAME}-web`,
  version: INFLOURA_VERSION,
};

export * from './api/index.js';
export * from './App.js';
