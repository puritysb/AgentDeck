// This code runs in the local deck host's osascript child. Never use global
// paste/return. Check the window, field and the exact message before submitting.
export const accessibilityHelpers = String.raw`
ObjC.import('ApplicationServices')
function attribute(node, key) {
  if (!node) return null
  const ref = Ref()
  // CFTypeRef* returns an opaque JXA Ref, including for strings and booleans.
  // Reusing that Ref as an AXUIElementRef throws "Ref has incompatible type".
  if ($.AXUIElementCopyAttributeValue(node, $(key), ref) !== 0) return null
  return ObjC.castRefToObject(ref[0])
}
function scalar(node, key) {
  const value = attribute(node, key)
  return value == null ? null : ObjC.unwrap(value)
}
function same(a, b) { return !!a && !!b && $.CFEqual(a, b) }
function children(node, key) {
  const arr = attribute(node, key || 'AXChildren')
  if (!arr) return []
  const out = []
  for (let i = Math.max(0, arr.count - 100); i < arr.count; ++i) out.push(arr.objectAtIndex(i))
  return out
}
function text(node, key) {
  const s = scalar(node, key)
  return typeof s === 'string' ? s : ''
}
function find(root, visit, limit = 480) {
  const stack = [root]
  for (let i = 0; i < limit && stack.length; ++i) {
    const node = stack.pop()
    const role = scalar(node, 'AXRole')
    if (visit(node, role)) return node
    if (['AXTextArea','AXTextField','AXStaticText','AXButton','AXImage','AXLink','AXMenuBar'].indexOf(role) < 0)
      for (const child of children(node)) stack.push(child)
  }
  return null
}
`
export const dotAccessibility = accessibilityHelpers + String.raw`
// Electron may draw the placeholder as a separate AXStaticText over
// a contenteditable. Restrict the search to the editor and the title bar.
function frame(node) {
  const rect = attribute(node,'AXFrame')
  if (!rect) return null
  const parts = /x:([-\d.]+)\s+y:([-\d.]+)\s+w:([\d.]+)\s+h:([\d.]+)/.exec(ObjC.unwrap(rect.description))
  return parts ? {x:+parts[1],y:+parts[2],w:+parts[3],h:+parts[4]} : null
}
function generic(s) {
  return /^(메시지 보내기|send a message|send message|message)[.… ]*$/i.test(s.trim())
}
function editorHint(field, item) {
  if (same(attribute(item,'AXParent'),field)) return true
  const a = frame(field), b = frame(item)
  if (a && b) return b.x >= a.x-24 && b.x <= a.x+a.w+8 && b.y >= a.y-18 && b.y <= a.y+a.h+8
  const parent = attribute(field,'AXParent')
  return !!parent && same(parent,attribute(item,'AXParent')) && scalar(parent,'AXRole') === 'AXGroup'
}
function atTop(win, field, node) {
  const w = frame(win), f = frame(field), n = frame(node)
  if (!w || !f || !n || n.y < w.y-1 || n.y > w.y+135 || n.y >= f.y) return false
  for (let i = 0, p = node; p && i < 15; ++i, p = attribute(p,'AXParent')) {
    if (same(p,win)) break
    if (['AXList','AXOutline','AXRow','AXLink','AXTable'].includes(scalar(p,'AXRole')) ||
        /sidebar|navigation|listitem|article|log|complementary/i.test(
          text(p,'AXSubrole')+' '+text(p,'AXIdentifier')+' '+text(p,'AXDOMIdentifier'))) return false
  }
  return true
}
function empty(field) {
  const value = scalar(field,'AXValue')
  if (value === '') return true
  // Never discard spaces or arbitrary text. A contenteditable can expose
  // its trailing paragraph break even before the first keystroke.
  if (typeof value === 'string' && /^[\r\n\u200b\uFEFF]{1,3}$/.test(value)) return true
  const count = scalar(field,'AXNumberOfCharacters')
  return (count === 0 || count === '0') && (value === null || (typeof value === 'string' && generic(value)))
}
// Some Electron editors surface their CSS hint as AXValue, including
// its character count. Never replace AXValue when that could be a draft.
function inlineHint(field) {
  const v = scalar(field,'AXValue')
  return scalar(field,'AXRole') === 'AXTextArea' && typeof v === 'string' &&
    /^(메시지 보내기|send a message|send message)[.…]*[\r\n]*$/i.test(v)
}
function idleEditor(field) { return empty(field) || inlineHint(field) }
function pressInApp(pid, code, part) {
  const data = part && $(part).dataUsingEncoding($.NSUTF16LittleEndianStringEncoding)
  const keys = [true,false].map(down => {
    const event = $.CGEventCreateKeyboardEvent(null, code, down)
    $.CGEventSetFlags(event, 0)
    if (data) $.CGEventKeyboardSetUnicodeString(ObjC.castRefToObject(event),part.length,data.bytes)
    return event
  })
  for (const key of keys) $.CGEventPostToPid(pid,key)
}
function editorText(field) {
  const value = scalar(field,'AXValue')
  return typeof value === 'string' ? value.replace(/[\r\n]+$/,'') : null
}
function partialTest(field) {
  if (!input.partial || !input.test || scalar(field,'AXRole') !== 'AXTextArea') return false
  const prefix = editorText(field)
  const id = input.success.split(' ')[1]
  return !!prefix && prefix.includes('Request ID: ' + id) && input.prompt.startsWith(prefix)
}
function insertInApp(pid, field, pinned, prefix = '') {
  function fail(reason) {
    reporter('diagnostic input-' + reason)
    return false
  }
  if (!postPermission() || /[\r\n]/.test(input.prompt)) return fail('access')
  ObjC.bindFunction('CGEventKeyboardSetUnicodeString',['void',['id','unsigned long','void *']])
  const chunks = input.prompt.slice(prefix.length).match(/.{1,8}/gu) || []
  const deadline = Date.now() + 18000
  let repaired = false
  const ready = () => pinned() && text(field,'AXSelectedText') === ''
  for (const part of chunks) {
    const expected = prefix + part
    let remaining = part
    for (;;) {
      if (Date.now() >= deadline) return fail('timeout')
      if (!ready()) return fail('focus')
      if (prefix ? editorText(field) !== prefix : !idleEditor(field)) return fail('changed')
      pressInApp(pid,0,remaining)
      // AXValue can lag well behind the key event. Do not inject another
      // chunk while a matching prefix is still being rendered.
      const start = Date.now()
      let last = null, stable = start, delayed = false
      do {
        delay(delayed ? 0.08 : 0.02)
        if (!ready()) return fail('focus')
        const value = editorText(field)
        last = !prefix && inlineHint(field) ? '' : value
        if (last === expected) break
        if (last !== null && (!last.startsWith(prefix) || !expected.startsWith(last))) return fail('changed')
        if (!delayed && Date.now()-start >= 400) { delayed = true; reporter('inputLag') }
        if (last !== prefix) stable = Date.now()
        if (last && last.length > prefix.length) prefix = last
      } while (Date.now()-start < 1800 && Date.now() < deadline)
      if (last === expected) { prefix = expected; break }
      // Repair at most one dropped text event in the entire request.
      // Never replay a Return, overwrite a draft, or guess unreadable text.
      if (last === null || !prefix || last !== prefix || Date.now()-stable < 500 ||
          repaired || Date.now() >= deadline || /[\uD800-\uDBFF]$/.test(prefix)) return fail('timeout')
      repaired = true
      remaining = expected.slice(prefix.length)
      reporter('inputRepair')
    }
  }
  return written(field) || fail('changed')
}
function written(field, v = scalar(field,'AXValue')) {
  return typeof v === 'string' && v.replace(/\r\n/g,'\n').replace(/[\n\u200b\uFEFF]+$/,'') === input.prompt
}
function dotPanel(win, field) {
  const ids = [text(win,'AXIdentifier'), text(field,'AXIdentifier')].join(' ')
  if (/(^|[^a-z])dot[-_. ]?(panel|composer|popover|menu|input)/i.test(ids)) return true
  const hints = ['AXPlaceholderValue','AXHelp','AXTitle','AXDescription'].map(k => text(field,k).trim())
  const hint = hints.join(' ')
  const exact = s => /^(message (your )?dot|ask (your )?dot|닷에게 메시지 보내기|닷에게 물어보기)[.… ]*$/i.test(s)
  if (hints.some(exact)) return true
  const title = s => /^(dot|dot [–—-] chatgpt|chatgpt [–—-] dot)$/i.test(s.trim())
  let editor = (input.resumeSaved && written(field)) || inlineHint(field) || hints.some(generic), header = title(text(win,'AXTitle'))
  if (editor && header) return true
  find(win, (node, role) => {
    if (!editor && role === 'AXStaticText' && generic(text(node,'AXValue')) && editorHint(field,node)) editor = true
    if (!header && ['AXHeading','AXToolbar','AXGroup','AXButton','AXStaticText'].includes(role)) {
      const semantic = role === 'AXToolbar' || /header|toolbar|banner/i.test(text(node,'AXIdentifier')+' '+text(node,'AXSubrole'))
      if (semantic && children(node).some(child => title(text(child,'AXValue') || text(child,'AXTitle')))) header = true
      if (!header && role !== 'AXGroup' && ['AXValue','AXTitle','AXDescription'].some(k => title(text(node,k))))
        header = semantic || atTop(win,field,node)
    }
    return editor && header
  })
  if (editor && header) return true
  const floating = ['AXFloatingWindow','AXSystemFloatingWindow','AXPopover'].indexOf(scalar(win,'AXSubrole')) >= 0
  return floating && (/^(your )?dot$/i.test(text(win,'AXTitle')) ||
    /message (your )?dot\b|ask (your )?dot\b|닷에게|닷에 메시지/i.test(hint) ||
    !!find(win, (node, role) => role === 'AXButton' &&
      /^(call( your dot)?|통화|전화 걸기|통화 시작)$/i.test(text(node,'AXDescription') || text(node,'AXTitle'))))
}
function replyLine(item) {
  return text(item,'AXValue').trim().split(/\r?\n/).pop().trim()
}
// Once Send has cleared the composer, the request ID is the correlation
// key. The editor and the active window may change while Dot responds.
let observedRequest = false, observedMarker = false, requestInView = false
function replyResult(win, limit) {
  if (!win) return ''
  let result = ''
  find(win, (item, role) => {
    if (role !== 'AXStaticText') return false
    const value = text(item,'AXValue').trim()
    const line = value.split(/\r?\n/).pop().trim()
    if (line === input.success) result = 'DONE'
    if (line === input.failure) result = 'BLOCKED'
    if (!result && input.prompt && value.includes(input.prompt)) {
      requestInView = true
      if (!observedRequest) reporter('requestVisible')
      observedRequest = true
    }
    if (!result && !observedMarker && value.includes(input.success.split(' ')[1]) && /^(DONE|BLOCKED)\b/i.test(line)) {
      observedMarker = true
      reporter('markerMismatch')
    }
    return !!result
  }, limit)
  return result
}
function recognized(win, field) {
  if (!input.previous || scalar(field,'AXRole') !== 'AXTextArea') return false
  return !!find(win,(node,role) => {
    if (role !== 'AXStaticText' || replyLine(node) !== input.previous) return false
    for (let p = attribute(node,'AXParent'), i = 0; p && i < 24; ++i, p = attribute(p,'AXParent')) {
      if (same(p,win)) break
      if (['AXOutline','AXLink','AXButton','AXTextArea','AXTextField'].includes(scalar(p,'AXRole')) ||
          /sidebar|navigation|complementary/i.test(text(p,'AXSubrole')+' '+text(p,'AXIdentifier'))) return false
    }
    return true
  })
}
// A title-less Electron conversation is eligible for first-time setup only.
// The user sees the actual window and explicitly selects it for the test.
// Cancellation, lost focus or a changed editor must not authorize any write.
function confirmTest() {
  try {
    const ko = /^ko/i.test(ObjC.unwrap($.NSLocale.preferredLanguages.firstObject))
    const ok = ko ? '기본 Dot 확인 및 테스트' : 'Confirm Dot and test'
    const cancel = ko ? '취소' : 'Cancel'
    const prompt = ko ? '지금 보이는 ChatGPT 대화가 기본 Dot인가요?\n계산 문제를 보냅니다. 정답이 확인되면 두 장치에서 이후 작업을 이 대화로 보낼 때 응답 ID로 대화를 확인합니다. 다른 대화라면 취소하세요.' :
      'Is the visible ChatGPT conversation your primary Dot?\nSend a calculation test. Both decks will use the successful reply ID to recognize this conversation for future tasks. Cancel if this is another chat.'
    if (typeof app.activate === 'function') app.activate()
    const answer = app.displayDialog(prompt,{withTitle:'AgentDeck',buttons:[cancel,ok],
      defaultButton:cancel,cancelButton:cancel,givingUpAfter:30})
    return !answer.gaveUp && answer.buttonReturned === ok
  } catch (_) { return false }
}
function reporter(line) {
  $.NSFileHandle.fileHandleWithStandardError.writeData($(line+'\n').dataUsingEncoding($.NSUTF8StringEncoding))
}
function sendTask() {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.openai.codex')
  if (Number(apps.count) !== 1) return 'APP'
  if (!$.AXIsProcessTrusted()) { postPermission(); return 'ACCESS' }
  const pid = apps.objectAtIndex(0).processIdentifier
  const target = $.AXUIElementCreateApplication(pid)
  $.AXUIElementSetMessagingTimeout(target, 0.4)
  // Electron can otherwise expose only a web area instead of the composer.
  $.AXUIElementSetAttributeValue(target, $('AXManualAccessibility'), $(true))
  const focused = () => attribute(target, 'AXFocusedUIElement')
  function windowOf(field) {
    const direct = attribute(field, 'AXWindow')
    if (direct) return direct
    for (let i = 0, n = field; n && i < 32; ++i, n = attribute(n,'AXParent'))
      if (scalar(n,'AXRole') === 'AXWindow') return n
    return null
  }
  const focusedWindow = () => attribute(target, 'AXFocusedWindow') || windowOf(focused())
  const before = focusedWindow()
  const live = win => same(win, focusedWindow()) && !!scalar(target, 'AXFrontmost')
  const editable = field => ['AXTextArea','AXTextField'].indexOf(scalar(field,'AXRole')) >= 0 &&
    scalar(field,'AXSubrole') !== 'AXSecureTextField' && !!scalar(field,'AXEnabled')
  let win, field, linked = false
  const known = (w,f) => {
    if (input.partial) return partialTest(f) || (idleEditor(f) && dotPanel(w,f))
    if (input.resumeSaved && (scalar(f,'AXRole') !== 'AXTextArea' || !written(f))) return false
    linked = recognized(w,f)
    return linked || dotPanel(w,f)
  }
  // A new AX reference can be CFEqual to one pointing at stale contents.
  // Read the live surface first. Only the exact per-request line can match.
  function readReply(current, original, wide) {
    const limit = wide ? 1600 : 480
    const active = replyResult(current, limit)
    if (active) { reporter('replyFocused'); return active }
    if (original && !same(original,current)) {
      const saved = replyResult(original, limit)
      if (saved) { reporter('replyOriginal'); return saved }
    }
    const main = attribute(target,'AXMainWindow')
    if (main && (!same(main,current) || (wide && !original))) {
      const primary = replyResult(main, limit)
      if (primary) { reporter('replyMain'); return primary }
    }
    return ''
  }
  // The independent reader has no prompt. Automatic refresh cannot
  // launch, type, click or send. A manual recheck can open Dot once.
  if (input.recheck === true) {
    reporter(input.refresh ? 'refresh' : 'recheck')
    const found = readReply(before,null,true)
    if (found) return found
    const editor = focused()
    if (!input.refresh && (!before || !editable(editor) || !same(windowOf(editor),before) || !dotPanel(before,editor))) {
      if (post() !== 'posted') return 'ACCESS'
      reporter('shortcut')
    }
    const until = Date.now() + input.waitMs
    while (Date.now() < until) {
      delay(0.85)
      const result = readReply(focusedWindow(),before,true)
      if (result) return result
    }
    return input.refresh ? 'TIMEOUT' : 'UNKNOWN'
  }
  if (typeof input.prompt !== 'string' || !input.prompt) return 'INPUT'
  const recovering = input.partial || input.resumeSaved
  if (recovering) {
    if (input.partial && !input.test) return 'DRAFT'
    const found = replyResult(before) || replyResult(attribute(target,'AXMainWindow'))
    if (found) return found
  }
  let launched = false
  const prior = focused()
  if (before && live(before) && editable(prior) && known(before,prior)) {
    win = before
    field = prior
  } else {
    if (post() !== 'posted') return 'ACCESS'
    reporter('shortcut')
    launched = true
    const until = Date.now() + 5000
    while (Date.now() < until) {
      delay(0.12)
      const w = focusedWindow()
      const f = focused()
      if (!w || !live(w) || !editable(f) || !same(windowOf(f),w)) continue
      if (recovering) {
        const result = replyResult(w)
        if (result) return result
      }
      if (!known(w,f)) continue
      win = w
      field = f
      break
    }
  }
  if (!win && recovering) return 'DRAFT'
  if (!win && input.test === true) {
    const w = focusedWindow(), f = focused()
    if (w && live(w) && editable(f) && same(windowOf(f),w) && scalar(f,'AXRole') === 'AXTextArea' &&
        (inlineHint(f) || (empty(f) && find(w,(n,r) => r === 'AXStaticText' && generic(text(n,'AXValue')))))) {
      if (!live(w) || !same(f,focused()) || !idleEditor(f)) return 'FOCUS'
      reporter('confirming')
      if (!confirmTest()) return 'PANEL'
      if (!live(w) && $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier ===
          $.NSProcessInfo.processInfo.processIdentifier) apps.objectAtIndex(0).activateWithOptions(0)
      const resume = Date.now() + 2500
      while (Date.now() < resume && (!live(w) || !same(f,focused()))) delay(0.1)
      if (!live(w) || !same(f,focused()) || !same(windowOf(f),w)) return 'FOCUS'
      reporter('confirmed')
      win = w
      field = f
    }
  }
  if (!win) {
    const w = focusedWindow(), f = focused()
    if (!w) return 'WINDOW'
    if (!live(w)) return 'FOCUS'
    if (!editable(f)) return 'FIELD'
    if (!same(windowOf(f),w)) return 'WINDOW'
    return 'PANEL'
  }
  const pinned = () => live(win) && same(field,focused()) && same(windowOf(field),win) && editable(field)
  if (!pinned()) return 'FOCUS'
  if (input.resumeSaved && !written(field)) return 'DRAFT'
  if (input.resumeSaved || (input.partial && !idleEditor(field))) {
    if (text(field,'AXSelectedText') !== '') return 'DRAFT'
    if (written(field)) {
      reporter('verified')
      reporter('draftMatch')
    } else {
      const prefix = editorText(field)
      if (!prefix || !partialTest(field)) return 'DRAFT'
      reporter('verified')
      reporter('partialMatch')
      reporter('typing')
      if (!insertInApp(pid,field,pinned,prefix)) return 'INPUT'
    }
  } else {
    if (!idleEditor(field)) {
      const v = scalar(field,'AXValue')
      reporter('diagnostic draft-' + (v == null ? 'absent' : typeof v !== 'string' ? 'type' : generic(v) ? 'hint' : 'text'))
      return 'DRAFT'
    }
    if (linked) {
      if (!recognized(win,field)) return 'PANEL'
      reporter('recognized')
    }
    if (!pinned() || !idleEditor(field)) return 'FOCUS'
    reporter('verified')
    const inline = inlineHint(field)
    if (inline) reporter('inline')
    if (!inline) {
      const status = $.AXUIElementSetAttributeValue(field,$('AXValue'),$(input.prompt))
      if (status === 0) delay(0.3)
    }
    if (inline || idleEditor(field)) {
      if (!pinned() || !idleEditor(field) || text(field,'AXSelectedText') !== '') return 'DRAFT'
      const status = $.AXUIElementSetAttributeValue(field,$('AXSelectedText'),$(input.prompt))
      if (status === 0) delay(0.4)
      if (idleEditor(field)) {
        reporter('typing')
        if (!insertInApp(pid,field,pinned)) return 'INPUT'
      }
    }
  }
  const until = Date.now() + 3500
  let button, matched = false, sawButton = false
  while (Date.now() < until) {
    delay(0.12)
    if (!pinned()) return 'FOCUS'
    if (!written(field)) {
      if (idleEditor(field)) continue
      return 'DRAFT'
    }
    if (!matched) reporter('written')
    matched = true
    const matches = []
    find(win, (item, role) => {
      if (role !== 'AXButton') return false
      const labels = ['AXTitle','AXDescription','AXHelp'].map(k => text(item,k).trim())
      if (labels.some(s => /^(send( message| prompt| now)?|보내기|전송|제출|메시지 (보내기|전송))(\s*\((return|enter|↵)\))?$/i.test(s))) {
        sawButton = true
        if (scalar(item,'AXEnabled')) matches.push(item)
      }
      return false
    })
    if (matches.length === 1) { button = matches[0]; break }
  }
  if (!matched) return 'INPUT'
  if (!button && (sawButton || scalar(field,'AXRole') !== 'AXTextArea')) return 'BUTTON'
  if (linked && !recognized(win,field)) return 'PANEL'
  if (recovering) {
    const found = replyResult(win)
    if (found) return found
    if (input.resumeSaved && observedRequest) return 'DRAFT'
  }
  // A missing AX read can be temporary during a redraw. Never refocus,
  // retype or follow a different window/editor. Read the live AX reference.
  function submissionGuard() {
    const end = Date.now() + 1000
    function stop(reason) {
      reporter('diagnostic submit-' + reason)
      return 'FOCUS'
    }
    for (;;) {
      const front = scalar(target,'AXFrontmost')
      const w = focusedWindow(), f = focused()
      if (front != null && !front) return stop('front')
      if (w && !same(w,win)) return stop('window')
      if (f && !same(f,field)) return stop('field')
      const value = scalar(f,'AXValue')
      const reason = !front ? 'front' : !w ? 'window' : !f ? 'field' :
        !editable(f) || !same(windowOf(f),win) ? 'editor' :
        value == null ? 'value' : ''
      if (!reason) {
        if (!written(f,value)) return stop('value')
        if (text(f,'AXSelectedText') !== '') return stop('selection')
        if (button && (!scalar(button,'AXEnabled') || !same(windowOf(button),win))) return 'BUTTON'
        field = f
        return ''
      }
      if (Date.now() >= end) return stop(reason)
      delay(0.08)
    }
  }
  // Electron can acknowledge AXPress without submitting its multiline
  // editor. Use one Return targeted to ChatGPT for an AXTextArea.
  const useReturn = !button || scalar(field,'AXRole') === 'AXTextArea'
  if (useReturn && !postPermission()) return 'ACCESS'
  const blocked = submissionGuard()
  if (blocked) return blocked
  if (!useReturn) {
    if ($.AXUIElementPerformAction(button,$('AXPress')) !== 0) return 'SEND'
  } else {
    reporter('enter')
    pressInApp(pid,36,null)
  }
  reporter('pressed')
  const submittedAt = Date.now()
  const deadline = submittedAt + input.waitMs
  // Electron can replace the conversation without replacing AXWindow.
  // If the Dot or the sent request has disappeared for several polls,
  // only an explicitly launched calculation test can restore that route.
  // Never send a second Return or target a different app or a busy editor.
  const originalWindow = win
  let missingSince = 0, checkedRoute = false, restored = false
  function idleForRestore(editor) {
    if (!editor || !editable(editor) || scalar(editor,'AXRole') !== 'AXTextArea' ||
        !same(windowOf(editor),originalWindow) || !idleEditor(editor) || text(editor,'AXSelectedText')) return false
    try {
      return $.CGEventSourceSecondsSinceLastEventType(0,10) >= 3 &&
        $.CGEventSourceSecondsSinceLastEventType(0,1) >= 3 &&
        live(originalWindow) && same(editor,focused())
    } catch (_) { return false }
  }
  let cleared = false, detached = false
  while (Date.now() < deadline) {
    delay(0.85)
    const current = focusedWindow()
    if (!cleared) {
      const original = same(windowOf(field),win)
      const replacement = original ? null : focused()
      const emptyNow = original ? idleEditor(field) :
        same(current,win) && editable(replacement) && same(windowOf(replacement),win) &&
          idleEditor(replacement) && dotPanel(win,replacement)
      if (emptyNow) {
        cleared = true
        reporter('cleared')
      } else {
        // The blank state is transient. A new draft or detached editor can
        // hide it. Still require the exact answer outside the editor, and
        // never accept the unsubmitted text as evidence of a reply.
        if (original && written(field)) {
          if (Date.now() - submittedAt > 12000) return 'UNKNOWN'
          continue
        }
        if (!detached) reporter('detached')
        detached = true
      }
    }
    const elapsed = Date.now() - submittedAt
    requestInView = false
    const result = readReply(current,win,elapsed >= 5000)
    if (result) return result
    if (!same(current,win)) {
      if (!detached) reporter('detached')
      detached = true
      const editor = focused()
      if (current && editable(editor) && same(windowOf(editor),current) && dotPanel(current,editor)) {
        win = current
        reporter('resumed')
      }
    }
    if (!cleared) continue
    if (elapsed >= 5000 && !restored && same(current,originalWindow)) {
      const editor = focused()
      const identified = editable(editor) && same(windowOf(editor),current) && dotPanel(current,editor)
      if (!checkedRoute) {
        reporter(identified ? 'dotVisible' : 'dotUnverified')
        checkedRoute = true
      }
      if ((identified && requestInView) || !input.test || !launched || linked || detached || observedMarker || !idleForRestore(editor)) {
        missingSince = 0
      } else if (!missingSince) {
        missingSince = Date.now()
      } else if (Date.now() - missingSince >= 3000 && idleForRestore(editor)) {
        restored = true
        if (post(pid) === 'posted') reporter('reopened')
      }
    }
    // Drop the original OSA process and its AX cache once. The caller
    // carries the same deadline and request ID into a read-only search.
    if (input.allowRefresh && elapsed >= 12000 && !detached && Date.now() < deadline) return 'REFRESH'
  }
  return detached ? 'UNKNOWN' : 'TIMEOUT'
}
try { sendTask() } catch (err) {
  reporter('diagnostic line-' + Number(err.line || 0))
  'ERROR'
}
`;
