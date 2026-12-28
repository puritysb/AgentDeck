import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { dotAccessibility } from '../dot-panel-ax.js';
import { panelRequest, panelSettings, panelDefaults } from '../dot-panel.js';

// Execute the shipped selector, target checks, and reply matcher. Only the
// platform bindings and clock are replaced.
function fixture(scenario: string) {
  const input = { ...panelRequest(undefined, 'b2a1'), waitMs: 2200 };
  const route = scenario.startsWith('route');
  if (route) Object.assign(input, { test: scenario !== 'routeTask', waitMs: 24000 });
  const recheck = scenario.startsWith('recheck');
  if (recheck) Object.assign(input, { recheck:true, prompt:undefined });
  let now = 0, writes = 0, presses = 0, opens = 0;
  let deferred: {at:number; value:string} | undefined;
  const list = (...items: object[]) => ({count: String(items.length), objectAtIndex: (i: number) => items[i]});
  const win: Record<string, unknown> = { AXRole: 'AXWindow', AXTitle: scenario === 'korean' ? 'Dot' : 'My Dot chat', AXSubrole: 'AXStandardWindow',
    AXIdentifier: ['main','korean'].includes(scenario) ? 'main' : 'dot-panel' };
  const field = { AXRole: 'AXTextArea', AXPlaceholderValue: '메시지 보내기', AXEnabled: true, AXWindow: win,
    AXValue: scenario === 'draft' ? 'do not lose this' : '' };
  const send = { AXRole: 'AXButton', AXEnabled: true, AXDescription: '메시지 보내기', AXWindow: win };
  win.AXChildren = scenario === 'two' ? list(field,send,send) : list(field,send);
  const overlay = scenario.startsWith('overlay');
  if (overlay) {
    const rect = (x: number, y: number) => ({description: 'x:'+x+' y:'+y+' w:280.0 h:30.0'});
    Object.assign(field, {AXFrame:rect(210,590), AXPlaceholderValue:undefined,
      AXValue:scenario === 'overlayDraft' ? 'keep this' : '\n'});
    const label = { AXRole:'AXStaticText', AXValue:'메시지 보내기', AXFrame:rect(215,scenario === 'overlayHistory' ? 380 : 592) };
    const header = { AXRole:'AXStaticText', AXValue:'Dot', AXFrame:rect(225,scenario === 'overlayMessage' ? 230 : 68),
      AXParent:scenario === 'overlaySidebar' ? { AXRole:'AXList' } : win };
    Object.assign(win, {AXFrame:rect(0,30), AXIdentifier:'main', AXChildren:list(header,label,field,send)});
  }
  const inline = scenario.startsWith('inline');
  if (inline) {
    const rect = (y: number) => ({description: 'x:220 y:'+y+' w:280.0 h:30.0'});
    Object.assign(field,{AXValue:'메시지 보내기', AXNumberOfCharacters:7, AXPlaceholderValue:undefined,
      AXFrame:rect(610), AXSelectedText:scenario==='inlineSelected' ? '메시지' : ''});
    Object.assign(win,{AXIdentifier:'main',AXFrame:rect(20),
      AXChildren:list({AXRole:'AXStaticText',AXValue:'Dot',AXFrame:rect(70),AXParent:win},field,send)});
    if (scenario === 'inlineDisabled') send.AXEnabled = false;
    if (scenario === 'inlineEnter') win.AXChildren = list(field,{AXRole:'AXStaticText',AXValue:'Dot',AXFrame:rect(70),AXParent:win});
  }
  if (scenario.startsWith('inlineResume')) {
    Object.assign(input,{test:true,partial:true});
    field.AXValue = input.prompt.slice(0,120);
    if (scenario === 'inlineResumeShort') field.AXValue = input.prompt.slice(0,40);
    if (scenario === 'inlineResumeEdit') field.AXValue += 'X';
    if (scenario === 'inlineResumeWrong') field.AXValue = field.AXValue.replace('b2a1','c328');
    if (scenario === 'inlineResumeAnswered') win.AXChildren = list(field,{AXRole:'AXStaticText',AXValue:input.success});
  }
  if (scenario.startsWith('resume')) {
    Object.assign(input,{test:true,partial:true});
    field.AXValue = scenario === 'resumeEdited' ? input.prompt+'x' : input.prompt;
    if (scenario === 'resumeDone') win.AXChildren = list(field,send,{AXRole:'AXStaticText',AXValue:input.success});
  }
  if (scenario.startsWith('inlineSaved')) {
    Object.assign(input,panelRequest('안내문을 작성해 줘','b2a1'),{test:false,resumeSaved:true});
    field.AXValue = input.prompt;
    if (scenario === 'inlineSavedOther') win.AXChildren=list(field,send);
    if (scenario === 'inlineSavedEdited') field.AXValue += 'x';
    if (scenario === 'inlineSavedEmpty') field.AXValue = '';
    if (scenario === 'inlineSavedSelected') Object.assign(field,{AXSelectedText:'안내문'});
    if (scenario === 'inlineSavedSent') win.AXChildren=list(field,send,{AXRole:'AXStaticText',AXValue:'Dot',AXFrame:{description:'x:220 y:70 w:280 h:30'},AXParent:win},
        {AXRole:'AXStaticText',AXValue:input.prompt});
    if (scenario === 'inlineSavedDone') win.AXChildren=list(field,{AXRole:'AXStaticText',AXValue:input.success});
  }
  const setup = scenario.startsWith('setup');
  if (setup) {
    win.AXIdentifier = 'main';
    Object.assign(field,{AXPlaceholderValue:undefined, AXValue:scenario === 'setupDraft' ? 'draft' : '\n'});
    const marker = {AXRole:'AXStaticText',AXValue:'DONE old 111',
      AXParent:scenario === 'setupSidebar' ? {AXRole:'AXLink'} : win};
    win.AXChildren = list(marker, {AXRole:'AXStaticText',AXValue:'메시지 보내기'},field,send);
    Object.assign(input,{test:!['setupRepeat','setupPrivate','setupSidebar'].includes(scenario),
      previous:scenario === 'setupPrivate' ? 'DONE other 111' :
        ['setupRepeat','setupSidebar'].includes(scenario) ? 'DONE old 111' : undefined});
  }
  const target: Record<string, unknown> = { AXFrontmost: false };
  if (scenario.startsWith('refresh')) {
    Object.assign(input,{recheck:true,refresh:true,prompt:undefined});
    if (scenario === 'refreshFound') target.AXMainWindow = {AXChildren:list({AXRole:'AXStaticText',AXValue:input.success})};
  }
  if (scenario === 'routePending') Object.assign(input, {allowRefresh:true});
  type Key = {down:boolean;code:number;part?:string};
  let checking = false, missed = false;
  const api = Object.assign((v: unknown) => typeof v === 'string' && inline && !v.startsWith('AX') && !v.startsWith(input.prompt)
    ? { dataUsingEncoding: () => ({bytes:v}) } : v, {
    CGEventCreateKeyboardEvent: (_: unknown, code:number, down:boolean) => ({down,code}),
    CGEventSetFlags() {},
    CGEventSourceSecondsSinceLastEventType() { return scenario === 'routeTyping' ? 0.1 : 12; },
    CGEventKeyboardSetUnicodeString(key:Key, length:number, part:string) {
      expect(part.length).toBe(length);
      key.part = part;
    },
    CGEventPostToPid(pid:number, key:Key) {
      expect(pid).toBe(42);
      if (!key.down) return;
      if (key.code === 36) {
        expect(field.AXValue).toBe(overlay ? input.prompt+'\n' : input.prompt);
        expect(key.part).toBeUndefined();
        api.AXUIElementPerformAction(send, 'AXPress');
      } else {
        writes++;
        const old = field.AXValue === '메시지 보내기' ? '' : field.AXValue;
        if (writes === 5 && scenario === 'inlineLag') {
          deferred = {at:now+900,value:old+key.part};
          return;
        }
        if (writes === 5 && scenario === 'inlineDropped') return;
        if (writes >= 5 && scenario === 'inlineStuck') return;
        if (writes === 5 && scenario === 'inlineOther') { field.AXValue = old + 'user text'; return; }
        if (writes === 5 && scenario === 'inlineHalf') { field.AXValue = old+key.part!.slice(0,4); return; }
        field.AXValue = old+key.part;
        if (scenario === 'inlineLost') target.AXFocusedUIElement = {};
      }
    },
    NSLocale: { preferredLanguages:{firstObject:'ko-KR'} },
    NSRunningApplication: { runningApplicationsWithBundleIdentifier: () => list({processIdentifier: 42}) },
    AXIsProcessTrusted: () => true, AXUIElementCreateApplication: () => target,
    AXUIElementSetMessagingTimeout: () => 0, CFEqual: (a: {alias?:unknown},b: {alias?:unknown}) => (a.alias ?? a) === (b.alias ?? b),
    AXUIElementCopyAttributeValue(obj: Record<string, unknown>, key: string, ref: unknown[]) {
      if (obj === send && key === 'AXEnabled') checking = true;
      if (checking && !presses && obj === target && key === 'AXFocusedUIElement') {
        if (scenario === 'submitMissing' || (scenario === 'submitLag' && !missed)) { missed = true; return -1; }
        if (scenario === 'submitChanged') target.AXFocusedUIElement = {...field};
        if (scenario === 'submitDraft') field.AXValue += 'x';
        if (scenario === 'submitSelection') Object.assign(field,{AXSelectedText:'draft'});
      }
      ref[0] = { pointer: obj[key] }; return key in obj ? 0 : -1;
    },
    AXUIElementSetAttributeValue(obj: typeof field, key: string, value: string) {
      if (key === 'AXManualAccessibility') return 0;
      expect(obj).toBe(field); expect(key).toBe(inline ? 'AXSelectedText' : 'AXValue');
      if (/^inline(Typing|Lost|Lag|Dropped|Stuck|Other|Half)/.test(scenario)) return -1;
      if (scenario === 'inlineLiteral') { field.AXValue += value; return 0; }
      writes++; field.AXValue = overlay ? value + '\n' : value;
      if (scenario === 'switch') target.AXFocusedUIElement = {};
      return 0;
    },
    AXUIElementPerformAction(button: typeof send, action: string) {
      expect(button).toBe(send); expect(action).toBe('AXPress');
      presses++;
      const replies: Record<string,string> = { good: input.success, wrong: 'DONE b2a1 110',
        echo: input.prompt, stale: 'DONE a111 111', blocked: input.failure };
      if (scenario !== 'uncleared') field.AXValue = inline ? '메시지 보내기' : overlay ? '\n' : '';
      if (scenario === 'newDraft') field.AXValue = 'new text after sending';
      if (scenario === 'earlyDetach') {
        Object.assign(field, {AXWindow:null});
        target.AXFocusedWindow = null;
        target.AXFocusedUIElement = null;
      }
      win.AXChildren = list(field, {AXRole:'AXStaticText', AXValue: overlay ? 'Answer\n'+input.success : replies[scenario] ?? input.success});
      return 0;
    },
  });
  const result = runInNewContext(dotAccessibility.replace(/function reporter\(line\) \{[^}]+\}/, 'function reporter() {}'), {
    app:{ displayDialog(_message: string, options: {buttons:string[]}) {
      if (scenario === 'setupSwitch') target.AXFocusedUIElement = {};
      if (scenario === 'setupChanged') field.AXValue = 'edited';
      return {buttonReturned:options.buttons[scenario === 'setupCancel' ? 0 : 1]};
    } },
    input, postPermission: () => true, $: api, ObjC: { import() {}, bindFunction() {},
      castRefToObject: (ref: {pointer: unknown}) => 'pointer' in ref ? ref.pointer : ref, unwrap: (x: unknown) => x }, Ref: () => [],
    Date: { now: () => now }, delay: (t: number) => {
      now += t * 1000;
      if (deferred && now >= deferred.at) {field.AXValue=deferred.value;deferred=undefined;}
      if (route && presses && opens === 1) {
        // Electron reuses the same AXWindow when switching conversations.
        win.AXChildren = list(field,{AXRole:'AXStaticText',AXValue:'DONE earlier 111'});
        if (scenario === 'routePending') {
          win.AXChildren = list(field,{AXRole:'AXStaticText',AXValue:input.prompt});
          return;
        }
        if (scenario === 'routeStale') return;
        if (scenario === 'routeSameHandle') {
          target.AXFocusedWindow = { ...win, AXChildren: list({AXRole:'AXStaticText',AXValue:input.success}), alias:win };
          return;
        }
        if (scenario === 'routeMain') {
          target.AXMainWindow = {...win, AXChildren:list({AXRole:'AXStaticText',AXValue:input.success})};
          return;
        }
        win.AXIdentifier = 'main';
        if (scenario === 'routeDraft') field.AXValue = 'unrelated work';
        if (scenario === 'routeBusy') target.AXFrontmost = false;
        if (scenario === 'routeTyping') field.AXValue = '';
        if (scenario === 'routeMissing') target.AXFocusedUIElement = null;
        if (scenario === 'routeUncleared') field.AXValue = input.prompt;
        if (scenario === 'routeReturns' && now>4500) win.AXChildren = list({AXRole:'AXStaticText',AXValue:input.success});
      }
      if (presses && scenario.startsWith('detach')) {
        if (t !== 0.85) return;
        if (now < 1800) win.AXChildren = list(field);
        else {
          const replacement = { ...win, AXChildren:list({AXRole:'AXStaticText',AXValue:input.success}) };
          const editor = { ...field, AXWindow:replacement };
          Object.assign(field, {AXWindow:null});
          if (scenario === 'detachWindow') Object.assign(target,{AXFocusedWindow:replacement,AXFocusedUIElement:editor});
          if (scenario === 'detachEditor') {
            target.AXFocusedWindow = null;
            target.AXFocusedUIElement = null;
            win.AXChildren = replacement.AXChildren;
          }
          if (scenario === 'detachLost') target.AXFocusedWindow = {};
        }
      }
    },
    post: () => {
      if (recheck) win.AXChildren=list(field, {AXRole:'AXStaticText', AXValue:scenario==='recheckWrong' ? 'DONE old 111' : input.success});
      if (opens && route) {
        expect(now).toBeGreaterThan(5000);
        win.AXIdentifier = 'dot-panel';
        win.AXChildren = list(field,{AXRole:'AXStaticText', AXValue:
          scenario === 'routeWrong' ? 'DONE b2a1 110' : scenario === 'routeBlocked' ? input.failure : input.success});
      }
      opens++;
      Object.assign(target, { AXFrontmost: true, AXFocusedUIElement: field, AXFocusedWindow: win });
      return 'posted';
    },
  }, {timeout: 500});
  return {result, writes, presses, opens};
}

it('runs the actual action script with a single launch, verified field write and send', () => {
  expect(fixture('good')).toEqual({ result: 'DONE', writes: 1, presses: 1, opens: 1 });
  expect(fixture('korean').result).toBe('DONE');
  expect(fixture('blocked').result).toBe('BLOCKED');
});
it('recognizes a separate Korean placeholder and an empty Electron paragraph', () => {
  expect(fixture('overlay')).toEqual({result:'DONE', opens:1, writes:1, presses:1});
  expect(fixture('overlayDraft')).toMatchObject({result:'DRAFT', writes:0, presses:0});
  for (const name of ['overlaySidebar','overlayHistory','overlayMessage']) {
    expect(fixture(name)).toMatchObject({result:'PANEL', writes:0, presses:0});
  }
});
it('handles an inline Korean hint with a Dot heading and verifies before one submission', () => {
  for (const name of ['inline','inlineTyping','inlineEnter']) {
    expect(fixture(name)).toMatchObject({result:'DONE', presses:1});
  }
  expect(fixture('inlineLost')).toMatchObject({writes:1,presses:0});
  expect(fixture('inlineLiteral')).toMatchObject({result:'DRAFT', presses:0});
  expect(fixture('inlineSelected')).toMatchObject({result:'DRAFT', writes:0,presses:0});
  expect(fixture('inlineDisabled')).toMatchObject({result:'BUTTON', presses:0});
});
it('waits for delayed input, fills only the missing suffix and never posts Return twice', () => {
  const count = fixture('inlineTyping').writes;
  expect(fixture('inlineLag')).toEqual({result:'DONE',writes:count,presses:1,opens:1});
  for (const name of ['inlineHalf','inlineDropped']) {
    expect(fixture(name)).toEqual({result:'DONE',writes:count+1,presses:1,opens:1});
  }
  expect(fixture('inlineStuck')).toMatchObject({result:'INPUT',writes:6,presses:0});
  expect(fixture('inlineOther')).toMatchObject({result:'INPUT',writes:5,presses:0});
});
it('continues a previous unsubmitted calculation only with its full ID and exact prefix', () => {
  const partial=fixture('inlineResume');
  expect(partial).toMatchObject({result:'DONE',presses:1});
  expect(partial.writes).toBeLessThan(fixture('inlineTyping').writes);
  for (const name of ['inlineResumeShort','inlineResumeWrong','inlineResumeEdit']) {
    expect(fixture(name)).toMatchObject({result:'DRAFT',writes:0,presses:0});
  }
  expect(fixture('inlineResumeAnswered')).toMatchObject({result:'DONE',writes:0,presses:0});
});
it('requires a confirmed test or the previous completion in a title-less conversation', () => {
  for (const name of ['setupConfirm','setupRepeat']) {
    expect(fixture(name)).toMatchObject({result:'DONE', writes:1, presses:1});
  }
  for (const name of ['setupPrivate','setupSidebar','setupDraft','setupCancel','setupSwitch','setupChanged']) {
    expect(fixture(name)).toMatchObject({writes:0, presses:0});
  }
});
it('refuses main chats, existing drafts, changes of focus and ambiguous send buttons', () => {
  expect(fixture('main')).toMatchObject({ result: 'PANEL', writes: 0, presses: 0 });
  expect(fixture('draft')).toMatchObject({ result: 'DRAFT', writes: 0, presses: 0 });
  expect(fixture('switch')).toMatchObject({ result: 'FOCUS', presses: 0 });
  expect(fixture('two')).toMatchObject({ result: 'BUTTON', presses: 0 });
});
it('never retries an uncertain submission or mistakes an echo, stale reply or wrong sum for success', () => {
  for (const name of ['echo','stale','wrong','uncleared']) {
    expect(fixture(name)).toMatchObject({ result:'TIMEOUT', presses:1 });
  }
});
it('continues reading after the composer or focused window changes without another submission', () => {
  for (const scenario of ['detachEditor','detachWindow','newDraft','earlyDetach']) {
    expect(fixture(scenario)).toEqual({result:'DONE', writes:1, presses:1, opens:1});
  }
  expect(fixture('detachLost')).toMatchObject({result:'UNKNOWN', presses:1});
});
it('recovers a changed conversation in the original window once, without another send', () => {
  for (const [name,result] of [['routeChanged','DONE'],['routeStale','DONE'],['routeBlocked','BLOCKED'],['routeWrong','TIMEOUT']]) {
    expect(fixture(name)).toEqual({result,opens:2,writes:1,presses:1});
  }
});
it('reads refreshed and main windows without stealing focus or resending', () => {
  for (const name of ['routeSameHandle','routeMain','routeReturns']) {
    expect(fixture(name)).toEqual({result:'DONE',opens:1,writes:1,presses:1});
  }
});
it('never interrupts drafts, typing, another app, or an ongoing or unconfirmed submission', () => {
  for (const name of ['routePending','routeDraft','routeBusy','routeTyping','routeMissing','routeUncleared','routeTask']) {
    expect(fixture(name)).toMatchObject({opens:1,writes:1,presses:1});
  }
});
it('moves a cleared request to a read-only probe even when no matching line is visible', () => {
  expect(fixture('routePending')).toEqual({result:'REFRESH',opens:1,writes:1,presses:1});
  expect(fixture('refreshFound')).toEqual({result:'DONE',opens:0,writes:0,presses:0});
  expect(fixture('refreshMissing')).toEqual({result:'TIMEOUT',opens:0,writes:0,presses:0});
});
it('rechecks the previous marker without typing, sending or accepting another test', () => {
  expect(fixture('recheck')).toEqual({result:'DONE', opens:1, writes:0, presses:0});
  expect(fixture('recheckWrong')).toEqual({result:'UNKNOWN', opens:1, writes:0, presses:0});
});
it('accepts a completely written but never submitted test after an interrupted input', () => {
  expect(fixture('resume')).toMatchObject({result:'DONE',writes:0,presses:1});
  expect(fixture('resumeEdited')).toMatchObject({result:'DRAFT',writes:0,presses:0});
  expect(fixture('resumeDone')).toMatchObject({result:'DONE',writes:0,presses:0});
});
it('requires a valid local opt-in and discards inactive text', () => {
  for (const task of ['', 'x'.repeat(501), 'x\ny']) {
    expect(() => panelSettings({ ...panelDefaults, mode: 'launcher', quick: 'task', task })).toThrow();
  }
  expect(panelSettings({...panelDefaults, task: 'unused'})).toEqual(panelDefaults);
  expect(() => panelSettings({...panelDefaults, mode: 'launcher', quick: 'unknown'})).toThrow();
});

// Exercise real CFTypeRef conversion without accessing another app or posting input.
it.runIf(process.platform === 'darwin')('reads a nested AX object from the JXA process itself', () => {
  const helpers = dotAccessibility.split('function dotPanel(')[0];
  const script = `
    ObjC.import('AppKit')
    ${helpers}
    const self = $.AXUIElementCreateApplication($.NSProcessInfo.processInfo.processIdentifier)
    $.AXUIElementSetMessagingTimeout(self, 0.4)
    $.AXUIElementSetAttributeValue(self, $("AXManualAccessibility"), $(true))
    // Initialize the osascript application menu before querying the process.
    console.log("AX self-test")
    let result = ''
    for (let i = 0; i < 6 && !result; ++i) {
      const bar = attribute(self, 'AXMenuBar')
      if (bar) result = text(bar,'AXRole')
    }
    result
  `;
  // AppKit cold start can exceed four seconds during native builds. Bound the
  // child separately from the AX messaging deadline and the test runner.
  expect(execFileSync('/usr/bin/osascript', ['-l','JavaScript','-e',script],
    { encoding: 'utf8', timeout: 20_000, stdio: 'pipe' }).trim()).toBe('AXMenuBar');
}, 25_000);

it('waits out a missing AX read but never submits to a changed editor or draft', () => {
  expect(fixture('submitLag')).toMatchObject({result:'DONE',writes:1,presses:1});
  for (const name of ['submitMissing','submitChanged','submitDraft','submitSelection']) {
    expect(fixture(name)).toMatchObject({result:'FOCUS',presses:0});
  }
});

it('only submits the entire matching unsent RUN draft in an identified Dot chat', () => {
  expect(fixture('inlineSaved')).toMatchObject({result:'DONE',writes:0,presses:1});
  expect(fixture('inlineSavedDone')).toMatchObject({result:'DONE',writes:0,presses:0});
  for (const name of ['inlineSavedEdited','inlineSavedEmpty','inlineSavedSelected','inlineSavedOther','inlineSavedSent']) {
    expect(fixture(name)).toMatchObject({result:'DRAFT',writes:0,presses:0});
  }
});
