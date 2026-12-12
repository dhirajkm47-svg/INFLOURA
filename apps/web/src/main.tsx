import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.js';
import './styles/index.css';
import { clearStoredApiKey } from './api/client.js';

// Remove any Operator API key left in this browser tab by an older console build.
clearStoredApiKey();

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Root DOM element #root not found');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
