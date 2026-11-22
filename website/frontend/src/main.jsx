import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { storeConfig } from './config/storeConfig.js';
import './styles.css';

document.title = storeConfig.metadata.title;
document.querySelector('meta[name="description"]')?.setAttribute('content', storeConfig.metadata.description);
document.querySelector('meta[property="og:title"]')?.setAttribute('content', storeConfig.metadata.title);
document.querySelector('meta[property="og:description"]')?.setAttribute('content', storeConfig.metadata.description);
document.querySelector('meta[property="og:site_name"]')?.setAttribute('content', storeConfig.metadata.siteName);
document.querySelector('meta[name="theme-color"]')?.setAttribute('content', storeConfig.metadata.themeColor);

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
