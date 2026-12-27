// Shows a "Why access?" button on record pages and opens the panel next to the record.
(() => {
  const recordId = () => location.pathname.match(/^\/lightning\/r\/(?:[^/]+\/)?([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)\//)?.[1];
  const FONT = '600 13px/1 system-ui, sans-serif';

  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'why-access-button';
  button.textContent = 'Why access?';
  button.style.cssText = `position:fixed;right:0;top:45%;z-index:2147483000;padding:12px 8px;border:0;border-radius:8px 0 0 8px;background:#0b5cab;color:#fff;font:${FONT};writing-mode:vertical-rl;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25)`;

  let panel;
  const panelUrl = () => `${chrome.runtime.getURL('panel.html')}#${new URLSearchParams({ host: location.hostname, record: recordId() })}`;

  const close = () => {
    panel?.remove();
    panel = undefined;
    refresh();
  };
  const open = () => {
    panel = document.createElement('div');
    panel.id = 'why-access-panel';
    panel.style.cssText = 'position:fixed;top:0;right:0;bottom:0;width:min(420px,100vw);z-index:2147483001;background:#fff;box-shadow:-4px 0 20px rgba(0,0,0,.25)';
    const frame = document.createElement('iframe');
    frame.title = 'Why access?';
    frame.src = panelUrl();
    frame.style.cssText = 'width:100%;height:100%;border:0';
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '✕';
    x.setAttribute('aria-label', 'Close Why access');
    x.style.cssText = `position:absolute;top:12px;right:12px;width:32px;height:32px;border:0;border-radius:6px;background:transparent;color:#fff;font:${FONT};cursor:pointer`;
    x.addEventListener('click', close);
    panel.append(frame, x);
    document.body.append(panel);
    refresh();
  };
  button.addEventListener('click', open);

  let shown;
  const refresh = () => {
    const id = recordId();
    if (id && !panel) document.body.append(button);
    else button.remove();
    if (panel && !id) return close();
    // Lightning changes records without loading a new page
    // Using replace keeps the browser's Back button working
    if (panel && id !== shown) panel.querySelector('iframe').contentWindow.location.replace(panelUrl());
    shown = id;
  };
  refresh();
  setInterval(() => {
    if (recordId() !== shown) refresh();
  }, 500);
})();
