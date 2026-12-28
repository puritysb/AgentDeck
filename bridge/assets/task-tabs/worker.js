/* global chrome, location, document, getComputedStyle, MutationObserver, addEventListener, removeEventListener */
/* global innerHeight, innerWidth, HTMLTextAreaElement, InputEvent */
// One user click grants temporary access to this tab. No content scripts on
// other pages, host permissions, web-accessible resources, or persistent state.
const links = new Map();
let selection;
// Chrome can take over 12 seconds to look up a tab when the Mac is busy.
// A new explicit selection supersedes this request immediately.
const selectionTimeout = 15_000;
const host = 'dev.agentdeck.task_tabs';

function providerFor(address) {
  let url;
  try { url = new URL(address); } catch { return; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  if (url.hostname === 'claude.ai' && /^\/duet(?:\/|$)/.test(url.pathname)) return 'claude-duet';
  if (url.hostname === 'gemini.google.com' && /^\/(?:u\/\d+\/)?(?:app|agent)(?:\/|$)/.test(url.pathname)) return 'gemini';
}

// Executed only in Chrome's isolated world in the selected top document.
// A positive, visible generation control is evidence of a turn. Its absence
// alone proves nothing. Do not read message text, prompts, titles or tokens.
function observe(id, provider) {
  globalThis.agentDeckStop?.();
  const here = location.href;
  const selector = ['Stop generating','Stop response','Stop generating response',
    'Stop streaming','대답 생성 중지','응답 생성 중지','생성 중지','응답 중지','답변 생성 중지']
    .map(label => 'button[aria-label="' + label + '"]').join(',');
  // Duet is a continuous conversation. Its composer stays enabled during
  // a reply. Only a typing status is evidence, never the composer or a title.
  const typing = ['Claude 입력 중','Claude is typing','Claude typing'];
  const statuses = ['[role="status"]','[aria-live="polite"]','[aria-live="assertive"]',
    '.sr-only','[data-testid="typing-indicator"]', ...typing.map(label => '[aria-label="' + label + '"]')].join(',');
  function visible(element) {
    if (element.closest(':disabled, [hidden], [inert], [aria-hidden="true"], [aria-disabled="true"], [contenteditable], [role="textbox"]')) return false;
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    return element.checkVisibility
      ? element.checkVisibility({ checkOpacity:true, checkVisibilityCSS:true })
      : getComputedStyle(element).visibility === 'visible';
  }
  function running() {
    for (const element of document.querySelectorAll(selector)) {
      if (visible(element)) return true;
    }
    if (provider !== 'claude-duet') return false;
    for (const element of document.querySelectorAll(statuses)) {
      // Never scan a transcript. Only compare direct, short accessibility
      // labels on status elements. Do not forward a label or any page text.
      if (element.closest('article, [data-message-id], [data-testid="user-message"], [data-testid="assistant-message"]')) continue;
      const node = element.firstChild;
      const label = element.getAttribute('aria-label') ??
        (element.childElementCount === 0 && node?.nodeType === 3 && !node.nextSibling ? node.nodeValue : '');
      if (label && label.length <= 32 && typing.includes(label.trim().replace(/(?:…|\.\.\.)$/, '')) && visible(element)) return true;
    }
    return false;
  }
  let last, timer, channel;
  function check() {
    timer = undefined;
    if (location.href !== here) return stop();
    if (!channel) return;
    const now = running();
    if (now !== last) {
      last = now;
      try { channel.postMessage({running:now}); }
      catch { stop(); }
    }
  }
  function schedule() {
    if (timer === undefined) timer = setTimeout(check, 250);
  }
  function bind(port) {
    if (channel || port.name !== id || port.sender?.id !== chrome.runtime.id) return;
    channel = port;
    channel.onDisconnect.addListener(stop);
    check();
  }
  const observer = new MutationObserver(schedule);
  function stop() {
    if (globalThis.agentDeckStop !== stop) return;
    delete globalThis.agentDeckStop;
    channel?.disconnect();
    channel = undefined;
    chrome.runtime.onConnect.removeListener(bind);
    observer.disconnect();
    clearTimeout(timer);
    removeEventListener('pagehide', stop);
    removeEventListener('popstate', check);
    removeEventListener('hashchange', check);
    globalThis.navigation?.removeEventListener('currententrychange', check);
  }
  observer.observe(document.documentElement, {subtree:true,childList:true,attributes:true,characterData:provider === 'claude-duet',
    attributeFilter:['aria-label','aria-live','role','aria-disabled','aria-hidden','disabled','hidden','inert','style','class']});
  addEventListener('pagehide', stop);
  addEventListener('popstate', check);
  addEventListener('hashchange', check);
  stop.id = id;
  stop.canWrite = () => location.href === here && !!channel && last === false && !running();
  globalThis.agentDeckStop = stop;
  // History API navigation need not change the DOM or fire popstate.
  globalThis.navigation?.addEventListener('currententrychange', check);
  chrome.runtime.onConnect.addListener(bind);
  return { here };
}

function display(tabId, text, title) {
  chrome.action.setBadgeText({tabId,text}).catch(() => {});
  chrome.action.setTitle({tabId,title}).catch(() => {});
}

// Only multiple conversations with the same service need a short code.
function tabBadge(link) {
  const peers = [...links.values()].filter(t => t.provider === link.provider);
  if (peers.length < 2) return '';
  const suffix = link.id.slice(-4);
  const matches = peers.map(t => t.id).filter(id => id.endsWith(suffix)).sort();
  return suffix.toUpperCase() + (matches.length > 1 ? '-' + (matches.indexOf(link.id) + 1) : '');
}
function refreshBadges(provider) {
  for (const link of links.values()) {
    if (!link.accepted || link.provider !== provider) continue;
    const [state, badge] = {
      watching:['Tab linked','ON'], working:['Working','…'], ended:['Turn ended','END'],
    }[link.state];
    const tag = tabBadge(link);
    display(link.tabId, tag.slice(0,4) || badge,
      state + (tag ? ' · ' + tag : '') + ' · Click to unlink from AgentDeck');
  }
}

// A late response to executeScript must not leave an observer running or
// remove the observer of a newer link in the very same document.
function stopObservation(tabId, documentId, id) {
  if (!documentId) return;
  chrome.scripting.executeScript({
    target:{tabId,documentIds:[documentId]}, args:[id],
    func:owner => { if (globalThis.agentDeckStop?.id === owner) globalThis.agentDeckStop(); },
  }).catch(() => {});
}

function unlink(link, error = false) {
  if (links.get(link.tabId) !== link) return;
  links.delete(link.tabId);
  if (editorJob?.link === link) endEditor(editorJob, 'changed');
  refreshBadges(link.provider);
  link.port?.disconnect();
  if (link.document) link.document.disconnect();
  else stopObservation(link.tabId, link.documentId, link.id);
  display(link.tabId, error ? '!' : '', error
    ? 'AgentDeck unavailable. Check the local host and daemon, then click to retry.'
    : 'Link this Gemini or Claude Duet tab with AgentDeck');
}

function report(link, running) {
  const state = running ? 'working' : link.state === 'working' ? 'ended' : link.state ?? 'watching';
  if (state === link.state) return;
  if (editorJob?.link === link && !editorJob.consumed) endEditor(editorJob,'changed');
  link.state = state;
  link.revision = Math.max(Date.now(), (link.revision ?? 0) + 1);
  link.accepted = false;
  const { id, provider, revision } = link;
  try { link.port.postMessage({ id, provider, state, revision, ...(state !== 'working' && {canCompose:true}) }); }
  catch { unlink(link, true); }
}

async function receive(link, frame) {
  const { tabId, id } = link;
  const current = () => links.get(tabId) === link && link.revision === frame.revision;
  if (!current()) return;
  if (frame.type === 'linked') {
    link.accepted = true;
    refreshBadges(link.provider);
    return;
  }
  if (!link.accepted || frame.type !== 'external_task_focus' || frame.version !== 1 || frame.id !== id) return;
  if (frame.intent !== undefined && (frame.intent !== 'compose' || link.state === 'working')) return;
  // Checks can complete out of order across ports. A delayed result must
  // never pull the user away from a newer selection or a different task.
  const request = {tabId, windowId:link.windowId};
  selection = request;
  const started = performance.now(), wall = Date.now();
  const wanted = () => current() && request === selection &&
    Math.max(performance.now() - started, Date.now() - wall) < selectionTimeout;
  try {
    // The live port is scoped to the original document. A second message
    // to a throttled background page can take tens of seconds. Check the
    // browser's current URL and lifecycle without waking that page.
    const tab = await chrome.tabs.get(tabId);
    if (!wanted()) return;
    if (tab.incognito || tab.frozen || tab.discarded || tab.pendingUrl || tab.url !== link.here) return unlink(link);
    request.windowId = tab.windowId;
    const active = await chrome.tabs.update(tabId, {active:true});
    if (!wanted() || active.url !== link.here) return;
    await chrome.windows.update(active.windowId,{focused:true});
    if (wanted() && frame.intent === 'compose') await openEditor(link, active.windowId, wanted);
  } catch { if (wanted()) unlink(link); }
  finally { if (selection === request) selection = undefined; }
}

chrome.action.onClicked.addListener(async tab => {
  const tabId = tab.id;
  if (!Number.isInteger(tabId)) return;
  const previous = links.get(tabId);
  if (previous) return unlink(previous);
  const provider = providerFor(tab.url);
  if (!provider || tab.incognito || tab.frozen || tab.discarded || tab.pendingUrl) {
    return display(tabId,'?', 'Choose a Gemini conversation or Claude Duet in a regular window.');
  }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), n => n.toString(16).padStart(2,'0')).join('');
  const link = {tabId, id, provider, here:tab.url, windowId:tab.windowId};
  links.set(tabId,link);
  display(tabId,'…','Waiting for AgentDeck');
  try {
    const [page] = await chrome.scripting.executeScript({target:{tabId}, func:observe, args:[id,provider]});
    if (links.get(tabId) !== link) return stopObservation(tabId, page?.documentId, id);
    link.documentId = page?.documentId;
    if (!link.documentId || page.frameId !== 0 || page.result?.here !== tab.url) return unlink(link);
    // Exactly this document, never another frame, tab or URL. Disconnection
    // revokes the link even on a same-URL reload or a back-forward cache hit.
    const channel = link.document = chrome.tabs.connect(tabId, {documentId:link.documentId, name:id});
    channel.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      unlink(link);
    });
    channel.onMessage.addListener(message => {
      if (links.get(tabId) !== link || typeof message?.running !== 'boolean') return;
      try {
        if (!link.port) {
          const port = link.port = chrome.runtime.connectNative(host);
          port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            unlink(link,true);
          });
          port.onMessage.addListener(frame => receive(link,frame));
        }
        report(link,message.running);
      } catch { unlink(link,true); }
    });
  } catch { unlink(link,true); }
});

// Respect a tab chosen by the user while a verification is still pending.
chrome.tabs.onActivated.addListener(({tabId, windowId}) => {
  if (editorJob?.windowId === windowId && editorJob && editorJob.link.tabId !== tabId) endEditor(editorJob,'changed');
  if (selection && selection.tabId !== tabId) selection = undefined;
});
chrome.windows.onFocusChanged.addListener(windowId => {
  if (selection && selection.windowId !== windowId) selection = undefined;
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  const link = links.get(tabId);
  // A frozen document cannot run its observer or signal the end of a turn.
  if (link && (change.status === 'loading' || change.frozen || change.discarded ||
      (change.url && change.url !== link.here))) unlink(link);
});
function closed(tabId) { const link = links.get(tabId); if (link) unlink(link); }
chrome.tabs.onRemoved.addListener(closed);
chrome.tabs.onReplaced.addListener((_, old) => closed(old));

// Only an empty editor request crosses the native port. The user types
// the message in an extension-owned window. A page, daemon or deck cannot
// supply a draft or trigger Send. The nonce is single-use and stays local.
let editorJob;
function validEditor(job) {
  const { link } = job;
  return job === editorJob && links.get(link.tabId) === link && link.accepted &&
    link.revision === job.revision && link.state !== 'working' &&
    Date.now() >= job.created && Date.now() - job.created < 5 * 60_000;
}
function endEditor(job, status) {
  if (!job || editorJob !== job) return;
  editorJob = undefined;
  try { job.port?.postMessage({status}); } catch { /* the user closed the editor */ }
}
function bindEditor(job) {
  if (!job.popup || !job.port) return;
  const sender = job.port.sender;
  if (!validEditor(job) || sender.tab?.windowId !== job.popup.id ||
      (job.popup.tabs?.length && sender.tab?.id !== job.popup.tabs[0].id)) return endEditor(job,'changed');
  if (job.preflight !== 'empty') return endEditor(job,job.preflight);
  job.ready = true;
  job.port.postMessage({status:'ready', provider:job.link.provider,
    tag:tabBadge(job.link)});
}
// Only the pinned top document can inspect its own input. The preflight
// receives no message and returns a status, never the text already there.
async function checkInput(link, text, started) {
  const {tabId,documentId} = link;
  const [result] = await chrome.scripting.executeScript({
    target:{tabId,documentIds:[documentId]}, func:writeInTab, args:[link.id,link.provider,text,started],
  });
  return result?.documentId === documentId && result.frameId === 0 ? result.result : undefined;
}
async function openEditor(link, windowId, wanted) {
  endEditor(editorJob,'changed');
  const check = await checkInput(link,null,Date.now()).catch(() => undefined);
  if (!wanted()) return;
  const preflight = ['empty','draft','changed'].includes(check) ? check : 'unavailable';
  const token = crypto.randomUUID();
  const page = chrome.runtime.getURL('compose.html');
  const job = editorJob = {link, token, page, windowId, preflight, revision:link.revision, created:Date.now()};
  try {
    job.popup = await chrome.windows.create({url:page + '#' + token, type:'popup', focused:true,
      width:482, height:360});
    bindEditor(job);
  } catch { endEditor(job,'unavailable'); }
}
async function submit(job, message) {
  if (job !== editorJob || !job.ready || job.consumed) return;
  job.consumed = true;
  const text = message?.text;
  if (message?.type !== 'submit' || typeof text !== 'string' || !text.trim() ||
      text.length > 500 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) return endEditor(job,'invalid');
  if (!validEditor(job)) return endEditor(job,'changed');
  const {link,windowId} = job;
  const started = Date.now();
  try {
    const foreground = await chrome.windows.getLastFocused();
    const tab = await chrome.tabs.get(link.tabId);
    if (!validEditor(job) || !foreground.focused || foreground.id !== job.popup.id ||
        !tab.active || tab.windowId !== windowId || tab.url !== link.here ||
        tab.incognito || tab.pendingUrl || tab.frozen || tab.discarded) return endEditor(job,'changed');
    await chrome.windows.update(windowId,{focused:true});
    if (!validEditor(job) || Date.now() - started > 10_000) return endEditor(job,'changed');
    const status = await checkInput(link,text,started);
    if (status !== 'attempted' && editorJob === job && (await chrome.windows.getLastFocused()).id === windowId) {
      await chrome.windows.update(job.popup.id, {focused:true}).catch(() => {});
    }
    endEditor(job,status ?? 'review');
  } catch { endEditor(job,'review'); }
}
chrome.runtime.onConnect?.addListener(port => {
  const job = editorJob;
  if (!job || job.port || port.name !== job.token || port.sender?.id !== chrome.runtime.id ||
      port.sender.url?.split('#')[0] !== job.page || port.sender.frameId !== 0) return;
  job.port = port;
  port.onDisconnect.addListener(() => endEditor(job,'changed'));
  port.onMessage.addListener(message => submit(job,message));
  bindEditor(job);
});

// In the pinned isolated world, null checks the destination without focus
// or editing. Text comes only from a trusted Send in the extension window.
// Never read replies, use the clipboard, submit on Enter or retry a write.
async function writeInTab(id, provider, text, started) {
  const owner = globalThis.agentDeckStop;
  const guard = () => Date.now() >= started && Date.now() - started < 12_000 &&
    owner?.id === id && owner === globalThis.agentDeckStop && owner.canWrite() &&
    (text === null || document.hasFocus()) && document.visibilityState === 'visible';
  const displayable = item => {
    if (!item.isConnected || item.closest(':disabled,[aria-disabled="true"],[hidden],[inert],[aria-hidden="true"],' +
        'article,[data-message-id],[role="dialog"],[role="menu"]')) return false;
    const rect = item.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.left < innerWidth &&
      rect.bottom > 0 && rect.right > 0 && item.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  };
  const active = (root, selector) => [...root.querySelectorAll(selector)].filter(displayable);
  const one = list => list.length === 1 ? list[0] : undefined;
  const field = () => one(active(document, provider === 'gemini'
    ? 'rich-textarea [contenteditable="true"], .ql-editor[contenteditable="true"]'
    : '.ProseMirror[contenteditable="true"], [role="textbox"][contenteditable="true"], ' +
      '[data-testid="chat-input"][contenteditable="true"], [contenteditable="plaintext-only"][role="textbox"], ' +
      'textarea[aria-label*="Claude Duet"], textarea[placeholder*="Claude"], textarea[placeholder*="Duet"]'));
  if (!guard()) return 'changed';
  const editor = field();
  if (!editor || editor.readOnly) return 'unavailable';
  const area = editor.tagName === 'TEXTAREA';
  const value = () => area ? editor.value : editor.textContent;
  const scope = editor.closest('form') ?? document;
  const extra = () => editor.querySelector('img,video,canvas,svg,object,[contenteditable="false"]') ||
      [...scope.querySelectorAll('input[type="file"]')].some(input => input.files?.length) ||
      active(scope, '[data-testid="attachment"],[data-testid="file-thumbnail"],' +
        'button[aria-label*="Remove attachment"],button[aria-label*="Remove file"],' +
        'button[aria-label*="첨부파일 삭제"],button[aria-label*="파일 삭제"]').length;
  if (value() || extra()) return 'draft';
  if (text === null) return 'empty';
  editor.focus({preventScroll:true});
  if (!guard() || field() !== editor || document.activeElement !== editor || value() || extra()) return 'changed';
  if (area) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, text);
    editor.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:text}));
  } else if (!document.execCommand('insertText', false, text)) return 'review';

  const labels = ['Send message','Send Message','Send','Send prompt','메시지 전송','메시지 보내기','보내기','전송','프롬프트 전송'];
  const selector = labels.map(name => 'button[aria-label="' + name + '"]').join(',');
  // The app may replace the disabled button after an input event. Wait
  // only for a positive, unique control. Leave an uncertain draft intact.
  for (let tick = 0; tick < 32; tick++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    if (!guard() || document.activeElement !== editor || field() !== editor || value() !== text || extra()) return 'review';
    const send = one(active(scope, selector));
    if (!send) continue;
    const box = send.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (!hit || !send.contains(hit) || !guard()) return 'review';
    send.click();
    return 'attempted';
  }
  return 'review';
}
