import { accessibilityHelpers } from './dot-panel-ax.js';

// The two signed desktop apps can contain multiple chats. Require a known
// primary chat, a prior confirmed reply, or explicit confirmation. Never learn a target from its
// generic window title, login fields, or a message in the sidebar.
export const connectorAccessibility =
  accessibilityHelpers +
  String.raw`
function report(name) {
  $.NSFileHandle.fileHandleWithStandardError.writeData($(name+'\n').dataUsingEncoding($.NSUTF8StringEncoding))
}
function executeAgent() {
  const clients = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(input.bundle)
  if (Number(clients.count) !== 1) return 'APP'
  const client = clients.objectAtIndex(0)
  if (ObjC.unwrap(client.bundleURL.path) !== input.path) return 'APP'
  if (!$.AXIsProcessTrusted()) return 'ACCESS'
  const target = $.AXUIElementCreateApplication(client.processIdentifier)
  $.AXUIElementSetMessagingTimeout(target,0.35)
  const ownerWindow = node => attribute(node,'AXWindow') || ancestor(node,'AXWindow')
  const getWindow = () => attribute(target,'AXFocusedWindow') || ownerWindow(attribute(target,'AXFocusedUIElement')) ||
    attribute(target,'AXMainWindow')
  const active = () => !!scalar(target,'AXFrontmost')
  const end = Date.now()+6500
  if (!input.probe && !active()) client.activateWithOptions(0)
  let win, editor
  const hints = node => ['AXPlaceholderValue','AXTitle','AXDescription','AXHelp','AXIdentifier']
    .map(k => text(node,k).trim()).filter(Boolean)
  const pickle = input.bundle==='com.pickle.desktop'
  function ancestor(node, role) {
    for(let parent=attribute(node,'AXParent'),i=0;parent && i<24;i++,parent=attribute(parent,'AXParent')) {
      if(scalar(parent,'AXRole')===role) return parent
      if(same(parent,win)) break
    }
  }
  // Pickle exposes both conversation cells and the composer as AXTextArea.
  // Its default chat is a selected navigation control, not a title.
  function primary(field) {
    if (pickle) return !!find(win,(n,r) => r==='AXButton' && !!scalar(n,'AXSelected') &&
      hints(n).some(v=>/^(기본 채팅|default chat|main chat)$/i.test(v)) &&
      !!ancestor(n,'AXScrollArea') && !ancestor(n,'AXTable') && !ancestor(n,'AXList'),1200)
    if (input.bundle!=='com.meta.endo' || text(win,'AXIdentifier')!=='hatch-full') return false
    const web=ancestor(field,'AXWebArea')
    if (!web || ancestor(web,'AXWebArea')) return false
    const url=attribute(web,'AXURL')
    if (!url) return false
    try {
      const value=ObjC.unwrap(url.absoluteString || url)
      return /^https:\/\/muse\.ai\/?$/.test(value) && !!find(web,(n,r) =>
        r==='AXGroup' && hints(n).some(label=>/^(채팅 대화|chat conversation)$/i.test(label)),1200)
    } catch (_) { return false }
  }
  // A native NSTextView can expose a settable AXValue with no AXEnabled.
  // Keep disabled fields excluded even if the accessibility API can edit them.
  const writable = node => {
    const enabled=scalar(node,'AXEnabled')
    if (enabled!=null || !pickle) return !!enabled
    const flag=Ref()
    return $.AXUIElementIsAttributeSettable(node,$('AXValue'),flag)===0 && !!flag[0]
  }
  const chatField = node => {
    if (pickle && ancestor(node,'AXTable')) return false
    if (!['AXTextArea','AXTextField'].includes(scalar(node,'AXRole')) ||
        scalar(node,'AXSubrole') === 'AXSecureTextField' || !writable(node)) return false
    const labels = hints(node).join(' ')
    if (/search|email|phone number|username|password|log ?in|verification|검색|이메일|전화번호|비밀번호|인증번호/i.test(labels)) return false
    return /message|composer|chat input|ask (your )?(muse|pickle)|메시지|메세지|대화 입력|질문하기/i.test(labels)
  }
  while (Date.now()<end) {
    win = getWindow()
    if (win && (input.probe || active())) {
      if (text(win,'AXIdentifier')==='login' || find(win,(n,role) => role==='AXButton' &&
          hints(n).some(v=>/^(로그인|카카오로 시작하기|휴대폰 번호로 시작하기|Google로 계속하기|Apple로 계속하기|sign in|log in|continue with (apple|google))$/i.test(v)),240)) return 'LOGIN'
      const candidates = []
      let fields=0, editable=0
      const consider = n => {
        if (pickle && ancestor(n,'AXTable')) return
        fields++
        if (writable(n)) editable++
        if (chatField(n) && !candidates.some(other=>same(other,n))) candidates.push(n)
      }
      find(win, (n,role) => {
        if (role==='AXTextArea'||role==='AXTextField') consider(n)
        return false
      },1200)
      if (pickle && !candidates.length) {
        const focus=attribute(target,'AXFocusedUIElement')
        if (focus && same(ownerWindow(focus),win) && scalar(focus,'AXRole')==='AXTextArea') consider(focus)
      }
      if (input.probe && candidates.length>1) return 'MULTIPLE'
      if (input.probe && !candidates.length && fields) return editable ? 'UNLABELED' : 'READ_ONLY'
      if (input.probe) return candidates.length===1 ? (primary(candidates[0]) ? 'PRIMARY' : 'FIELD_FOUND') : 'FIELD'
      if (candidates.length>1) return 'FIELD'
      if (candidates.length===1) { editor=candidates[0]; break }
    }
    delay(0.18)
  }
  if (input.probe || !win) return 'WINDOW'
  report('window')
  if (!active()) return 'FOCUS'
  report('active')
  if (!editor) return 'FIELD'
  // WebKit can bridge the web area as a separate process. Its AXWindow
  // sometimes points to a remote proxy, even when the exact same element
  // is still a descendant of the selected native window.
  const contained = node => same(ownerWindow(node),win) ||
    (!pickle && !!find(win,n=>same(n,node),1200))
  const current = () => active() && same(getWindow(),win) && contained(editor)
  const pinned = () => current() && same(attribute(target,'AXFocusedUIElement'),editor) && writable(editor) && (chatField(editor) || exact())
  const empty = () => {
    const v = scalar(editor,'AXValue')
    if (v==='' || (typeof v==='string' && /^[\r\n\u200b\uFEFF]{1,3}$/.test(v))) return true
    const count=scalar(editor,'AXNumberOfCharacters')
    return (count===0 || count==='0') && (v==null || /^(메시지 보내기|send message|send a message)$/i.test(v))
  }
  const exact = () => text(editor,'AXValue').replace(/\r?\n$/,'')===input.prompt
  function result(previous) {
    let seen=''
    find(win,(n,role) => {
      const cell = pickle && role==='AXTextArea' && !same(n,editor) && ancestor(n,'AXTable')
      if (role!=='AXStaticText' && !cell) return false
      const value = (text(n,'AXValue') || (cell && text(n,'AXDescription')) || '')
        .replace(/[\u200b\uFEFF]/g,'').trim()
      const line = value.split(/\r?\n/).pop().trim()
      if (!line || (input.prompt && value.includes(input.prompt)) ||
          (previous ? line!==previous : line!==input.success && line!==input.failure)) return false
      let p=attribute(n,'AXParent')
      for (let i=0; p && i<32 && !same(p,win); p=attribute(p,'AXParent'),i++) {
        if (['AXOutline','AXButton','AXTextArea','AXTextField','AXLink'].includes(scalar(p,'AXRole')) ||
            /sidebar|navigation|complementary/i.test(text(p,'AXIdentifier')+' '+text(p,'AXSubrole'))) return false
      }
      if (!same(p,win) && (pickle || !ancestor(n,'AXWebArea'))) return false
      seen=previous || (line===input.success?'DONE':'BLOCKED')
      return true
    },1600)
    return seen
  }
  if (!same(getWindow(),win)) return 'WINDOW'
  report('stable')
  if (!contained(editor)) return 'FIELD'
  report('contained')
  if (!active()) return 'FOCUS'
  if (input.recheck) {
    const by=Date.now()+input.waitMs
    while(Date.now()<by && current()) {
      if (empty()) {
        const status=result('')
        if (status) { report('cleared');report('reply');return status }
      }
      delay(0.4)
    }
    return 'UNKNOWN'
  }
  if (!empty()) return 'DRAFT'
  if (result('')) return 'PANEL'
  const main = primary(editor)
  const linked = main || (input.previous && result(input.previous))
  if (!linked) {
    report('confirming')
    const ko = /^ko/i.test(ObjC.unwrap($.NSLocale.preferredLanguages.firstObject))
    const accept = ko ? '내 비서에 보내기' : 'Send to my agent'
    const cancel = ko ? '취소' : 'Cancel'
    const question = ko ? '뒤에 열린 '+input.name+' 대화가 본인의 AI 비서인지 확인하세요. 친구나 그룹 대화에서는 취소하세요.\n\n' :
      'Confirm the visible '+input.name+' chat is your personal AI agent. Cancel for contacts or groups.\n\n'
    try {
      const choice=app.displayDialog(question+input.task,{withTitle:'AgentDeck',buttons:[cancel,accept],
        defaultButton:cancel,cancelButton:cancel,givingUpAfter:30})
      if (choice.gaveUp || choice.buttonReturned!==accept) return 'PANEL'
    } catch (_) { return 'PANEL' }
    report('confirmed')
    const resume=Date.now()+2000
    while(!active() && Date.now()<resume) delay(0.1)
  } else report('recognized')
  if (!current() || !empty() || (main && !primary(editor))) return 'FOCUS'
  if (!pinned()) {
    $.AXUIElementSetAttributeValue(editor,$('AXFocused'),$(true))
    delay(0.15)
  }
  if (main && !pickle && !pinned() && current() && empty()) {
    // WebKit focus may arrive a few run-loop turns after setting AXFocused.
    const by=Date.now()+1200
    while (!pinned() && Date.now()<by) delay(0.1)
  }
  if (!pinned() || !empty() || text(editor,'AXSelectedText')) return 'FOCUS'
  report('verified')
  if ($.AXUIElementSetAttributeValue(editor,$('AXValue'),$(input.prompt))!==0) {
    if (!pinned() || !empty() || $.AXUIElementSetAttributeValue(editor,$('AXSelectedText'),$(input.prompt))!==0) return 'INPUT'
  }
  const writtenBy=Date.now()+1800
  while (!exact() && Date.now()<writtenBy && pinned()) delay(0.1)
  if (!exact()) return 'INPUT'
  report('written')
  const deadline = Date.now()+2200
  let send
  while (Date.now()<deadline) {
    delay(0.1)
    if (!pinned() || !exact()) return 'FOCUS'
    const buttons=[]
    find(win,(n,r) => {
      if (r==='AXButton' && hints(n).some(label=>/^(send( message| prompt)?|sendButton|sendMessageButton|보내기|전송|메시지 (보내기|전송))(\s*\((enter|return|↵)\))?$/i.test(label))) buttons.push(n)
      return false
    },1200)
    if (buttons.length>1) return 'BUTTON'
    if (buttons.length===1 && scalar(buttons[0],'AXEnabled')) {send=buttons[0];break}
  }
  if (!send || !contained(send)) return 'BUTTON'
  if (linked && !(main ? primary(editor) : result(input.previous))) return 'PANEL'
  if (!pinned() || !exact() || !scalar(send,'AXEnabled')) return 'FOCUS'
  report('attempt')
  if ($.AXUIElementPerformAction(send,$('AXPress'))!==0) return 'UNKNOWN'
  report('pressed')
  const until = Date.now()+input.waitMs
  let cleared=false
  while(Date.now()<until) {
    delay(0.4)
    if (!cleared && empty()) { cleared=true;report('cleared') }
    if (cleared && same(getWindow(),win)) {
      const status=result('')
      if (status) { report('reply');return status }
    } else if (!cleared && Date.now()>until-input.waitMs+5000) return 'UNKNOWN'
  }
  return 'TIMEOUT'
}
try { executeAgent() } catch (_) { 'ERROR' }
`;
