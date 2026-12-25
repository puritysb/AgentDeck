/*
  Property Inspector wiring.

  Two jobs beyond the shared setup logic:
   1. `$UD.connect()` — the SDK handshake every plugin's inspector performs.
     Studio passes the port, the action context and the UI LANGUAGE on the
     query string, and `localizeUI()` runs on the socket opening, translating
     every [data-localize] element from <language>.json.
   2. The "Setup tutorial" button, which opens the full-page H5 tutorial in its
     own window through the SDK's `$UD.openView` — plus an "open in browser"
     link beside it, because openView's window can land behind Studio (or not
     appear at all, Ulanzi QA 1.8.1 on Windows) and a second path that cannot
     be hidden is cheaper than explaining where the first one went.

  Nothing here may be load-bearing for the tutorial itself. The panel's English
  text is in the markup and the probe runs on its own, so a Studio that never
  answers costs the reader the translation and the popup — not the
  instructions. This is deliberate: the review that asked for this panel was
  opened by a configuration section that showed nothing.
*/
(function () {
  'use strict';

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
        $UD.sendToPlugin({event: 'checkAgents'});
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
          $UD.sendToPlugin(request);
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

  // Relative to the plugin root, per the SDK's openView contract (local html
  // path, base path only — parameters travel in the `param` argument).
  var TUTORIAL_PATH = './property-inspector/tutorial.html';
  var TUTORIAL_W = 900;
  var TUTORIAL_H = 780;

  if (typeof $UD !== 'undefined' && typeof $UD.connect === 'function') {
    try {
      if (typeof $UD.onSendToPropertyInspector === 'function' && typeof $UD.onConnected === 'function') {
        $UD.onConnected(function () { $UD.sendToPlugin({event: 'getPanel'}); });
        $UD.onSendToPropertyInspector(function (message) {
          var data = message.payload;
          if (data && data.event === 'agentStatus') {
            var output = document.getElementById('adAgentStatus');
            if (output) output.textContent = data.status;
            return;
          }
          if (!data || (data.event !== 'panel' && data.event !== 'panelError')) return;
          var box = document.getElementById('dotPanel');
          var note = document.getElementById('dotNote');
          if (data.event === 'panelError') { note.textContent = 'Save failed'; return; }
          var panel = data.panel;
          renderAgents(data.connectors, function (connectors) {
            $UD.sendToPlugin({ event: 'setConnectors', connectors: connectors });
          });
          var mode = document.getElementById('dotMode');
          var shots = document.getElementById('dotShots');
          box.hidden = false;
          mode.value = panel.mode === 'off' ? 'off' : panel.shortcut;
          shots.checked = panel.appshots;
          var quick = document.getElementById('dotQuick');
          var task = document.getElementById('dotTask');
          quick.value = panel.quick || '';
          task.value = panel.task || '';
          quick.onchange = function () { task.hidden = quick.value !== 'task'; };
          quick.onchange();
          var test = document.getElementById('dotTry');
          test.disabled = panel.mode !== 'launcher';
          test.onclick = function () { $UD.sendToPlugin({ event: 'tryPanel' }); };
          if (note.textContent === 'Saving…') note.textContent = 'Saved';
          document.getElementById('dotSave').onclick = function () {
            if (mode.value !== 'off' && quick.value === 'task' && !task.value.trim()) {
              note.textContent = 'Enter a task';
              return;
            }
            note.textContent = 'Saving…';
            $UD.sendToPlugin({ event: 'setPanel', panel: {
              mode: mode.value === 'off' ? 'off' : 'launcher',
              shortcut: mode.value === 'off' ? panel.shortcut : mode.value,
              quick: mode.value !== 'off' && quick.value || undefined,
              task: mode.value !== 'off' && quick.value === 'task' ? task.value.trim() : undefined,
              appshots: shots.checked, usb: panel.usb && mode.value !== 'cmd-period'
            }});
          };
        });
      }
      $UD.connect('com.ulanzi.ulanzistudio.agentdeck.key');
    } catch (err) {
      // A failed handshake must not take the tutorial down with it.
      if (typeof Utils !== 'undefined' && Utils.warn) Utils.warn('[AgentDeck] $UD.connect failed: ' + err);
    }
  }

  function tutorialParam() {
    return (typeof $UD !== 'undefined' && $UD.language) ? { language: $UD.language } : null;
  }

  // Same page in the system browser: Studio resolves a `local` openUrl path
  // against the plugin root; window.open (no Studio) resolves against this page.
  var browserLink = document.getElementById('tutorialBrowser');
  if (browserLink) {
    browserLink.addEventListener('click', function (event) {
      event.preventDefault();
      AgentDeckSetup.openExternal(TUTORIAL_PATH, true, tutorialParam(), './tutorial.html');
    });
  }

  var tutorial = document.getElementById('tutorial');
  if (tutorial) {
    if (typeof $UD !== 'undefined' && typeof $UD.openView === 'function') {
      tutorial.addEventListener('click', function () {
        // Pass the language on so the popup opens in the same language as the
        // panel: it performs its own $UD.connect(), and connect() reads
        // `language` from the query string before falling back to the webview
        // locale.
        var param = tutorialParam();
        // Fire-and-forget: openView has no ack, and the window it opens does
        // not reliably come to the front. Where it went is stated statically in
        // the markup rather than announced here — see inspector.html.
        $UD.openView(TUTORIAL_PATH, TUTORIAL_W, TUTORIAL_H, undefined, undefined, param);
      });
    } else {
      // No host to open a window for us (a plain browser, or an older Studio).
      // A button that silently does nothing is worse than no button.
      tutorial.classList.add('hide');
    }
  }

  AgentDeckSetup.init();
})();
