import '@fontsource-variable/geist';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { takePairingKey } from './route';
import { watchTheme } from './theme';

watchTheme();
const pairingKey = takePairingKey();
createRoot(document.querySelector('#root')!).render(<StrictMode><App pairingKey={pairingKey} /></StrictMode>);
