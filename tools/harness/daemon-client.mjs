import { connectCDP, launchChrome } from './cdp.mjs';
export async function connect() {
  const chrome = launchChrome(), cdp = connectCDP(chrome);
  return { ...cdp, close: () => chrome.kill() };
}
