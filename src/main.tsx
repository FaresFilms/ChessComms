import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { LocalPlayView } from './components/LocalPlayView';

const isPlayerRoute = window.location.pathname.startsWith('/play');

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isPlayerRoute ? <LocalPlayView /> : <App />}</StrictMode>,
);
