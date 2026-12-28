/* global chrome, document, window, location */
// This extension page is the only place where a message can originate.
const field = document.getElementById('text');
const send = document.getElementById('send');
const cancel = document.getElementById('cancel');
const note = document.getElementById('status');
const port = chrome.runtime.connect({name:location.hash.slice(1)});
const reasons = {
  changed:'The original conversation is no longer selected or ready. Check it before writing again.',
  draft:'The conversation has a draft or an attachment. Nothing was replaced.',
  invalid:'Use one line of up to 500 characters.',
  unavailable:'Could not identify one message field. Use the original conversation.',
  review:'Check the original conversation for a draft or reply. AgentDeck will not try again.',
};
let ready = false;
let closed = false;
const valid = () => field.value.trim() && field.value.length <= 500 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(field.value);
function finish(status) {
  if (closed) return;
  closed = true;
  ready = false;
  field.disabled = send.disabled = true;
  if (status === 'attempted') return window.close();
  if (!field.value) {
    document.getElementById('to').textContent = 'Check the original conversation';
    field.hidden = send.hidden = true;
  } else {
    // A check may have failed after typing. Keep the message selectable.
    field.readOnly = true;
    field.disabled = false;
  }
  note.textContent = reasons[status] ?? reasons.review;
  note.className = 'error';
  cancel.disabled = false;
  cancel.textContent = 'Close';
}
port.onDisconnect.addListener(() => finish('review'));
port.onMessage.addListener(({status,provider,tag}) => {
  if (closed) return;
  if (status !== 'ready') return finish(status);
  if (!['gemini','claude-duet'].includes(provider)) return finish('changed');
  const name = provider === 'gemini' ? 'Gemini' : 'Claude Duet';
  document.getElementById('to').textContent = 'Write to ' + name;
  document.getElementById('site').textContent = (provider === 'gemini' ? 'gemini.google.com' : 'claude.ai') +
    (tag ? ' · ' + tag : '');
  note.textContent = 'One message to the selected tab. Existing drafts and model settings stay in place.';
  ready = true;
  field.disabled = false;
  field.focus();
});
field.addEventListener('input', () => {
  send.disabled = !ready || !valid();
  if (ready) note.textContent = field.value && !valid() ? reasons.invalid :
    'One message to the selected tab. Existing drafts and model settings stay in place.';
});
cancel.addEventListener('click', () => window.close());
window.addEventListener('keydown', e => { if (e.key === 'Escape') window.close(); });
send.addEventListener('click', e => {
  if (!ready || !e.isTrusted || !document.hasFocus() || !valid()) return;
  ready = false;
  field.disabled = send.disabled = true;
  cancel.disabled = true;
  note.textContent = 'Checking the conversation and its draft…';
  try { port.postMessage({type:'submit', text:field.value}); } catch { finish('changed'); }
});
