import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@canvas/design/styles.css';
import './styles/page.css';
import { App } from './app/App';
import { plainAddress } from './app/address';
import { loadKits } from './features/kits';
import { keepTheme, printsLight } from '@canvas/design';
import { loadWorkspace } from './lib/workspace';

const address = plainAddress(location.href);
if (address !== location.href) history.replaceState(history.state, '', address);

// The repo's brand kit, if one is chosen, loads beside the app rather than after it.
void loadKits();
// And the person's name, for what they write.
void loadWorkspace();
// The looks of a page's words come now, as a document can be opened from the list while the canvas is
// stopped, and the browser never asks again for a font that did not come.
for (const style of ['', 'italic ', 'bold ']) {
  for (const family of ['--font-serif', '--font-sans', '--font-mono']) {
    const name = getComputedStyle(document.documentElement).getPropertyValue(family);
    void document.fonts.load(`${style}16px ${name}`).catch(() => {});
  }
}

keepTheme();
printsLight();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
