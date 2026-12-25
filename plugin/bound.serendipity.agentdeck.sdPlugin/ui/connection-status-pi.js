/* AgentDeck — connection status widget shared by every action's Property
 * Inspector (issue 307). Plain JS, no build step: this file ships verbatim in the
 * plugin bundle and is loaded by both connection-status-pi.html and
 * launcher-pi.html *after* sdpi-components.js, which is what actually opens
 * the PI <-> plugin WebSocket (via the global `connectElgatoStreamDeckSocket`
 * hook Stream Deck calls) and exposes it as `window.SDPIComponents.streamDeckClient`.
 * This script never redefines that hook — it only rides the already-open
 * connection.
 *
 * Message shapes are the mirror of plugin/src/connection-status-pi.ts:
 *   plugin -> PI:  { event: 'connectionStatus', connected, daemonStatusLabel,
 *                    daemonPath, port, lastProbeAt, lastRetryAt }
 *   PI -> plugin:  { event: 'retryNow' } | { event: 'requestConnectionStatus' }
 *
 * Timestamps ride as raw epoch-ms; relative time ("12s ago") is computed here
 * against this page's own clock so it stays live while the PI sits open,
 * rather than freezing at whatever the plugin's send-time snapshot said.
 */
(function () {
  'use strict';

  function formatAgo(epochMs) {
    if (!epochMs) return 'never';
    var deltaMs = Date.now() - epochMs;
    if (deltaMs < 1500) return 'just now';
    var s = Math.floor(deltaMs / 1000);
    if (s < 60) return s + 's ago';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm ago';
    var h = Math.floor(m / 60);
    return h + 'h ago';
  }

  // One local setting shared by both deck hosts. Never include MCP credentials here.
  function renderAgents(value, send) {
    if (!value) return;
    var box = document.getElementById('adAgents');
    var names = ['Muse', 'Pickle'];
    if (!box) {
      box = document.createElement('div');
      box.id = 'adAgents';
      box.className = 'ad-conn';
      box.innerHTML = '<strong>Agent Connector · Mac · Preview</strong>'
        + '<p>Shared by both decks. Open your own assistant chat in the Mac app. Confirm the destination if the plugin cannot identify the chat.</p>'
        + names.map(function (name) {
          return '<p><label>' + name + ' <select id="mode' + name + '"><option value="off">Off</option><option value="open">Open only</option><option value="task">Send saved task</option></select></label>'
            + '<br><input aria-label="' + name + ' task" id="task' + name + '" maxlength="500" placeholder="Task for ' + name + '" hidden></p>';
        }).join('')
        + '<p>Tap RUN to send. Hold RUN to open. Keep the chat visible until DONE. Tasks are saved locally as plain text. Avoid secrets.</p>'
        + '<button class="ad-conn-retry" type="button">Save agents</button> <span role="status"></span><p><button class="ad-conn-retry" type="button" id="adCheckApps">Check apps</button> <button class="ad-conn-retry" type="button" id="runMuse" hidden>Run Muse task</button> <button class="ad-conn-retry" type="button" id="runPickle" hidden>Run Pickle task</button> <span id="adAgentStatus"  role="status"></span></p>';
      document.body.appendChild(box);
      box.querySelector('#adCheckApps').onclick = function () {
        box.querySelector('#adAgentStatus').textContent = 'Checking…';
        window.SDPIComponents.streamDeckClient.send('sendToPlugin', { event: 'checkAgents' });
      };
      var status = box.querySelector('span');
      function dirty() { box.dataset.dirty = 'yes'; status.textContent = 'Unsaved'; }
      names.forEach(function (name) {
        var mode = box.querySelector('#mode' + name);
        var task = box.querySelector('#task' + name);
        mode.onchange = function () { dirty(); task.hidden = mode.value !== 'task'; };
        task.oninput = dirty;
        box.querySelector('#run' + name).onclick = function (event) {
          if (!event.isTrusted || mode.value !== 'task') return;
          if (box.dataset.dirty || box.dataset.pending) { status.textContent = 'Save agents first'; return; }
          box.querySelector('#adAgentStatus').textContent = 'Running ' + name + '…';
          var request = { event: 'runSavedAgent', id: name.toLowerCase(), displayed: task.value };
          window.SDPIComponents.streamDeckClient.send('sendToPlugin', request);
        };
      });
      box.querySelector('button').onclick = function () {
        var next = {};
        for (var name of names) {
          var pref = { mode: box.querySelector('#mode' + name).value };
          if (pref.mode === 'task') {
            pref.task = box.querySelector('#task' + name).value.trim();
            if (!pref.task) { status.textContent = 'Enter a task for ' + name; return; }
          }
          next[name.toLowerCase()] = pref;
        }
        box.dataset.pending = JSON.stringify(next);
        status.textContent = 'Saving…';
        send(next);
      };
    }
    if (box.dataset.pending) {
      var ok = box.dataset.pending === JSON.stringify(value);
      delete box.dataset.pending;
      box.querySelector('span').textContent = ok ? 'Saved' : 'Check settings and retry';
      if (ok) delete box.dataset.dirty;
    }
    if (box.dataset.dirty) return;
    names.forEach(function (name) {
      var pref = value[name.toLowerCase()];
      var task = box.querySelector('#task' + name);
      box.querySelector('#mode' + name).value = pref.mode;
      task.hidden = pref.mode !== 'task';
      box.querySelector('#run' + name).hidden = task.hidden;
      if (task.value !== (pref.task || '')) task.value = pref.task || '';
    });
  }

  function renderPanel(value) {
    if (!value) return;
    var box = document.getElementById('adPanel');
    if (!box) {
      box = document.createElement('div');
      box.className = 'ad-conn';
      box.id = 'adPanel';
      box.innerHTML = '<strong>Mac menu bar · Dot</strong><p>Applies to all decks on this Mac. Enable Show in menu bar in ChatGPT. Match Open your dot below. A conflicting shortcut can affect the front app.</p>'
        + '<label>Mode <select id="adMode"><option value="off">Off</option><option value="launcher">Launcher</option></select></label>'
        + '<p><label>Shortcut <select id="adShortcut"><option value="cmd-period">⌘ .</option><option>F13</option></select></label></p>'
        + '<p><label>Tap <select id="dotQuick"><option value="">Open only</option><option value="test">Run calculation test</option><option value="task">Send saved task</option></select></label></p>'
        + '<p><input id="dotTask" type="text" maxlength="500" placeholder="Task for your primary dot" hidden></p>'
        + '<p>Tap RUN to send the saved task. Hold RUN for 0.6 s or tap DONE to open the chat without sending. DONE lasts 3 seconds. Leave Dot open for the reply. Tasks are saved locally in plain text. Avoid secrets.</p>'
        + '<label><input id="adAppshots" type="checkbox"> Appshots via F14 (set in ChatGPT)</label><br>'
        + '<label><input id="adUsb" type="checkbox"> IPS10 USB via F13 (Node daemon)</label>'
        + '<p>Allow Accessibility for Stream Deck.</p>'
        + '<button class="ad-conn-retry" type="button">Save</button> <button class="ad-conn-retry" id="adTry" type="button">More actions</button> <span role="status"></span>';
      document.body.appendChild(box);
      var shortcut = box.querySelector('#adShortcut');
      var usb = box.querySelector('#adUsb');
      var quick = box.querySelector('#dotQuick');
      var task = box.querySelector('#dotTask');
      quick.onchange = function () { task.hidden = quick.value !== 'task'; };
      task.oninput = function () { box.dataset.dirty = 'yes'; };
      shortcut.onchange = function () {
        usb.disabled = shortcut.value !== 'F13';
        if (usb.disabled) usb.checked = false;
      };
      box.onchange = function () { box.dataset.dirty = 'yes'; box.querySelector('span').textContent = ''; };
      box.querySelector('button').onclick = function () {
        var input = { mode: box.querySelector('#adMode').value, shortcut: shortcut.value,
          appshots: box.querySelector('#adAppshots').checked, usb: usb.checked };
        if (input.mode === 'launcher' && quick.value) {
          input.quick = quick.value;
          if (quick.value === 'task') {
            input.task = task.value.trim();
            if (!input.task) { box.querySelector('span').textContent = 'Enter a task'; return; }
          }
        }
        box.dataset.pending = JSON.stringify(input);
        box.querySelector('span').textContent = 'Saving…';
        window.SDPIComponents.streamDeckClient.send('sendToPlugin', { event: 'setPanel', panel: input });
      };
    }
    var test = box.querySelector('#adTry');
    test.disabled = value.mode !== 'launcher';
    test.onclick = function () {
      window.SDPIComponents.streamDeckClient.send('sendToPlugin', { event: 'tryPanel' });
    };
    if (box.dataset.pending) {
      box.querySelector('span').textContent = box.dataset.pending === JSON.stringify(value) ? 'Saved' : 'Save failed';
      delete box.dataset.pending;
      delete box.dataset.dirty;
    }
    if (box.dataset.dirty) return;
    box.querySelector('#dotQuick').value = value.quick || '';
    box.querySelector('#dotTask').value = value.task || '';
    box.querySelector('#dotTask').hidden = value.quick !== 'task';
    box.querySelector('#adMode').value = value.mode;
    box.querySelector('#adShortcut').value = value.shortcut;
    box.querySelector('#adAppshots').checked = value.appshots;
    box.querySelector('#adUsb').checked = value.usb;
    box.querySelector('#adUsb').disabled = value.shortcut !== 'F13';
  }

  function render(payload) {
    renderPanel(payload.panel);
    renderAgents(payload.connectors, function (connectors) {
      window.SDPIComponents.streamDeckClient.send('sendToPlugin', { event: 'setConnectors', connectors: connectors });
    });
    var dot = document.getElementById('adConnDot');
    var line = document.getElementById('adConnLine');
    var pathEl = document.getElementById('adConnPath');
    var meta = document.getElementById('adConnMeta');
    if (!line) return;

    var connLabel = payload.connected ? 'Connected' : 'Offline';
    var portLabel = payload.port ? 'port ' + payload.port : 'no port';
    line.textContent = connLabel + ' · ' + payload.daemonStatusLabel + ' · ' + portLabel;

    if (dot) {
      var state = payload.connected ? 'ok' : (payload.daemonStatusLabel === 'Daemon not found' ? 'error' : 'warn');
      dot.setAttribute('data-state', state);
    }
    if (pathEl) pathEl.textContent = payload.daemonPath;
    if (meta) {
      var probe = 'probed ' + formatAgo(payload.lastProbeAt);
      var retry = payload.lastRetryAt ? ' · retried ' + formatAgo(payload.lastRetryAt) : '';
      meta.textContent = probe + retry;
    }
  }

  function init() {
    var sdpi = window.SDPIComponents;
    var client = sdpi && sdpi.streamDeckClient;
    if (!client) return;

    var retryBtn = document.getElementById('adConnRetry');
    var line = document.getElementById('adConnLine');

    client.sendToPropertyInspector.subscribe(function (msg) {
      var payload = msg && msg.payload;
      if (payload && payload.event === 'agentStatus') {
        var output = document.getElementById('adAgentStatus');
        if (output) output.textContent = payload.status;
        return;
      }
      if (payload && payload.event === 'connectionStatus') render(payload);
    });

    if (retryBtn) {
      retryBtn.addEventListener('click', function () {
        retryBtn.disabled = true;
        if (line) line.textContent = 'Retrying…';
        client.send('sendToPlugin', { event: 'retryNow' });
        // The plugin answers with a fresh 'connectionStatus' push; this is
        // only a floor so the button can't stay stuck disabled if that
        // answer is ever lost (e.g. the PI closed mid-retry).
        setTimeout(function () { retryBtn.disabled = false; }, 1500);
      });
    }

    // Ask immediately rather than only relying on the plugin's own
    // onDidAppear push, in case this script finishes initializing after that
    // event already fired.
    client.send('sendToPlugin', { event: 'requestConnectionStatus' });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
