// The only part that touches your Salesforce session. The panel sends a path and gets the data back.
import { get } from './session.js';

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const fromPanel = sender.id === chrome.runtime.id && sender.url?.startsWith(chrome.runtime.getURL('panel.html'));
  if (!fromPanel) return false;
  // In Firefox, each container has its own cookies
  const storeId = sender.tab?.cookieStoreId;
  get(message.host, message.path, {
    getCookie: (details) => chrome.cookies.get(storeId ? { ...details, storeId } : details),
    fetch: (...args) => fetch(...args),
  }).then(
    (data) => reply({ data }),
    (error) => reply({ error: error.message })
  );
  return true;
});
