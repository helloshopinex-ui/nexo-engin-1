import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/components.css';
import { App } from './App';

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root is missing from index.html');

// StrictMode is intentionally on in development only: double-invoked effects
// catch engine leaks early, but the extra mount cycle is noisy in the Babylon
// render loop, so production builds mount once.
const tree = <App />;

createRoot(container).render(import.meta.env.DEV ? <StrictMode>{tree}</StrictMode> : tree);
