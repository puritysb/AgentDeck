# App Store Connect Metadata Draft — AgentDeck

Copy-ready text for the App Store Connect submission form. Each field respects Apple's character limits. The existing app record's primary language is English (U.S.); Korean and Japanese are additional localizations.

**App Name is locale-specific**: the U.S. App Store already has an unrelated app using the name "AgentDeck", so the primary (English/U.S.) listing uses "AgentDeck Dashboard" instead. Korean and Japanese stores have no such conflict, so those localizations use the true brand name "AgentDeck" — matching every other surface (GitHub, README, marketing site).

**Promotional Text / Description / What's New are platform-specific**: this app record covers both a macOS App and an iOS App version in ASC, each with its own version-level metadata fields. The two platforms are *not* feature-equivalent — only the macOS app runs the in-process Swift daemon, APME scoring, voice input, and Claude Code hook installer. The iOS/iPadOS app mirrors live state from a paired Mac, while its built-in synthetic Device Preview remains available without a Mac. Each locale section below therefore gives separate **macOS App** and **iOS App** variants for these three fields. App Name, Subtitle, and Keywords stay shared across platforms.

**Platforms**: macOS 26+ · iOS/iPadOS 17+
**Bundle ID**: `bound.serendipity.agent.deck`
**App Category**: Primary — Developer Tools · Secondary — Productivity
**Content Rating**: 4+ (no user-generated content, no ads, no external links to age-restricted sites)
**Price**: Free

## Prepared macOS 2.5.0 update text

### English — macOS What's New

```text
• See linked personal agents in the aquarium without adding to your session count. AgentDeck for Mac can show OpenClaw and Hermes directly. Other agents need a connected source.
• Click a linked conversation in the aquarium to return to its browser tab. You review any message in the browser before sending it.
• Session Island groups sessions by agent and uses less CPU while idle. It can find a running Claude Code session again after iTerm2 restarts.
```

### Korean — macOS 새로운 기능

```text
• 수족관에서 연결한 개인 에이전트의 활동을 확인하세요. 세션 수에는 포함되지 않습니다. Mac 앱에서 OpenClaw와 Hermes를 직접 연결할 수 있으며, 그 밖의 에이전트는 별도로 연결해야 합니다.
• 수족관에서 대화가 연결된 캐릭터를 클릭하면 해당 브라우저 탭으로 돌아갑니다. 메시지는 브라우저에서 확인한 뒤 보낼 수 있습니다.
• 세션 아일랜드가 에이전트별로 세션을 모아 보여 주고, 대기 중 CPU 사용량을 줄였습니다. iTerm2를 재시작한 뒤에도 실행 중인 Claude Code 세션을 다시 찾을 수 있습니다.
```

### Japanese — macOS このバージョンの新機能

```text
• 水槽で連携中のパーソナルエージェントの様子を確認できます。セッション数には含まれません。Mac アプリから OpenClaw と Hermes に直接接続できます。ほかのエージェントには別途連携が必要です。
• 水槽で会話に紐づいたキャラクターをクリックすると、ブラウザの該当タブに戻ります。メッセージはブラウザで確認してから送信できます。
• Session Island でセッションをエージェント別にまとめ、待機中の CPU 使用量を抑えました。iTerm2 の再起動後も、実行中の Claude Code セッションを再び見つけられます。
```

## Prepared iOS 2.5.0 update text

### English — iOS What's New

```text
• See the personal agents linked on your computer in the aquarium on iPhone and iPad. Their status is read-only and stays separate from sessions that need a response.
• On clear nights, the aquarium shows the current phase of the Moon. Try both the pixel and 3D views.
```

### Korean — iOS 새로운 기능

```text
• 컴퓨터에 연결한 개인 에이전트를 iPhone과 iPad의 수족관에서 볼 수 있습니다. 에이전트의 상태는 읽기 전용이며 응답이 필요한 세션과 구분해 표시됩니다.
• 맑은 밤에는 수족관에 오늘의 달 모양이 나타납니다. 픽셀 화면과 3D 화면에서 모두 확인해 보세요.
```

### Japanese — iOS このバージョンの新機能

```text
• コンピュータで連携したパーソナルエージェントが iPhone と iPad の水槽に登場します。状態は閲覧専用で、応答が必要なセッションとは区別して表示されます。
• 晴れた夜には、その日の月の満ち欠けが水槽に映ります。ピクセルと 3D の両方の表示で楽しめます。
```

## Prepared macOS 2.4.1 update text

### English — macOS What's New

```text
• When you change the review provider or server address, AgentDeck clears the selected model and API key so the previous key stays with its original destination.
• AgentDeck now recognizes the Waveshare P4 4-inch display.
```

### Korean — macOS 새로운 기능

```text
• 작업 평가 서비스나 서버 주소를 바꾸면 선택한 모델과 API 키가 초기화됩니다. 이전 키가 새 서버로 전송되는 일을 방지합니다.
• 이제 Waveshare P4 4인치 디스플레이를 인식합니다.
```

### Japanese — macOS このバージョンの新機能

```text
• タスク評価のサービスやサーバーのアドレスを変更すると、モデルと API キーの選択が解除されます。以前のキーが新しいサーバーに送信されるのを防ぎます。
• Waveshare P4 の4インチディスプレイを認識できるようになりました。
```

## Prepared macOS 2.4.0 update text

### English — macOS What's New

```text
• Try Session Island with two sample sessions. Browse with the keyboard, hide preview details and respond to supported requests without leaving your work.
• Open Recent Work in Session Island to review tasks completed in the past 24 hours. Each task shows the request and, when available, the final reply, token usage and AI evaluation.
• Choose Pixel Aquarium or Living Aquarium. Both follow the time of day and seasons, with weather effects when recent data is available.
• Review the full command and reason before answering an OpenClaw approval.
```

### Korean — macOS 새로운 기능

```text
• 샘플 세션 두 개로 세션 아일랜드를 체험해 보세요. 키보드로 세션을 탐색하고 미리보기에서 세부 내용을 숨길 수 있습니다. 바로 응답할 수 있는 요청은 아일랜드에서 처리하세요.
• 세션 아일랜드의 Recent Work에서 지난 24시간 동안 완료한 작업을 확인하세요. 작업별 요청과 함께 기록이 있는 경우 최종 응답, 토큰 사용량, AI 평가도 볼 수 있습니다.
• Pixel Aquarium과 Living Aquarium 중 하나를 선택하세요. 두 화면 모두 시간대와 계절에 따라 바뀌고, 최신 날씨 정보가 있으면 비나 눈도 표시합니다.
• OpenClaw 승인 요청에 답하기 전에 명령어 전체와 승인이 필요한 이유를 확인할 수 있습니다.
```

### Japanese — macOS このバージョンの新機能

```text
• 2つのサンプルセッションでセッションアイランドを試せます。キーボードでセッションを選び、プレビューの詳細を隠したり、対応するリクエストにその場で回答したりできます。
• セッションアイランドの「Recent Work」で、過去24時間に完了したタスクを振り返れます。タスクごとに依頼内容と、記録がある場合は最終回答、トークン使用量、AIによる評価を確認できます。
• Pixel AquariumとLiving Aquariumから選べます。どちらも時間帯や季節に合わせて変化し、最新の天気情報があれば雨や雪も表示します。
• OpenClawの承認リクエストに回答する前に、コマンド全文と承認が必要な理由を確認できます。
```

## Prepared iOS 2.4.0 update text

### English — iOS What's New

```text
• Choose Pixel Aquarium or Living Aquarium on iPhone and iPad. Both reflect the time of day, seasons and recent weather. Updates keep your saved choice.
• On the Dashboard connected to your Mac, review the full command and reason before answering an OpenClaw approval.
```

### Korean — iOS 새로운 기능

```text
• iPhone과 iPad에서 Pixel Aquarium과 Living Aquarium 중 하나를 선택하세요. 시간대와 계절, 최근 날씨에 따라 풍경이 바뀝니다. 업데이트해도 기존 선택은 유지됩니다.
• Mac에 연결한 대시보드에서 OpenClaw 승인 요청에 답하기 전에 명령어 전체와 승인이 필요한 이유를 확인할 수 있습니다.
```

### Japanese — iOS このバージョンの新機能

```text
• iPhoneとiPadでPixel AquariumとLiving Aquariumから選べます。時間帯や季節、最近の天気に合わせて景色が変わります。アップデート後も選択した水槽を引き継ぎます。
• Macに接続したダッシュボードで、OpenClawの承認リクエストに回答する前にコマンド全文と承認が必要な理由を確認できます。
```

## Prepared macOS 2.3.1 update text

### English — macOS What's New

```text
• AgentDeck verifies the macOS account behind local control requests. Compatible Stream Deck and Ulanzi Studio plugins can still connect when AgentDeck runs on its own.
• If Codex asks you to review updated AgentDeck hooks, open /hooks in the Codex CLI and review the AgentDeck entries to resume session updates.
```

### Korean — macOS 새로운 기능

```text
• AgentDeck은 로컬 제어 요청을 보낸 macOS 계정을 확인합니다. AgentDeck을 단독으로 실행할 때도 호환되는 Stream Deck과 Ulanzi Studio 플러그인을 연결할 수 있습니다.
• Codex에서 업데이트된 AgentDeck 훅을 검토하라는 메시지가 나오면 Codex CLI에서 /hooks를 열고 AgentDeck 항목을 검토하세요. 훅을 신뢰하면 세션 업데이트가 다시 표시됩니다.
```

### Japanese — macOS このバージョンの新機能

```text
• AgentDeck は、ローカルの操作リクエストを送った macOS アカウントを確認します。AgentDeck の単独動作時も、対応する Stream Deck と Ulanzi Studio のプラグインを接続できます。
• Codex で更新された AgentDeck フックの確認を求められたら、Codex CLI の /hooks を開いて AgentDeck の項目を確認してください。フックを信頼すると、セッションの更新が再び表示されます。
```

## Prepared macOS 2.3.0 update text

Candidate copy for the release after macOS 2.2.4. Match it to the signed build
and the [notch storyboard](../apple/appstore-submission/APP_PREVIEW_STORYBOARD.md#notch-mode-for-the-next-macos-release).

### English — macOS What's New

```text
• See sessions and usage beside the camera on a MacBook with a notch. On any Mac, choose Session island → Always Show in Settings and select a display. Click the island to see waiting sessions first, or right-click for Control Tower.
• Click a session to return to its running app. For local Claude Code and Codex sessions, iTerm2 3.7 or later can open the original tab or pane when the updated hook identifies it. Sessions without a known local destination open in the Dashboard.
• Aquarium residents share the visible water more evenly. On Mac with spoken replies enabled, OpenClaw can now read the answer to each consecutive dictation.
• The same setting adds “Open session” to the menu-bar session list’s context menu, including on displays without a notch.
```

### Korean — macOS 새로운 기능

```text
• 노치가 있는 MacBook에서는 카메라 양옆에 세션과 사용량이 보입니다. 노치가 없는 Mac에서도 설정의 Session island에서 Always Show를 선택하고 표시할 모니터를 지정할 수 있습니다. 아일랜드를 클릭하면 응답을 기다리는 세션이 먼저 보이고, 보조 클릭하면 Control Tower가 열립니다.
• 세션을 클릭하면 작업하던 앱으로 돌아갑니다. 로컬 Claude Code와 Codex 세션의 경우, 업데이트된 훅이 위치를 확인하면 iTerm2 3.7 이상에서 해당 탭이나 패널로 이동합니다. 이동할 곳을 확인할 수 없는 세션은 대시보드에서 열립니다.
• 수족관의 개체들이 화면에 고르게 배치됩니다. 음성 읽기를 켜면 OpenClaw에 연이어 말한 각 질문의 답을 들을 수 있습니다.
• 같은 설정을 켜면 노치가 없는 화면에서도 메뉴 막대에서 세션을 보조 클릭해 “Open session”을 선택할 수 있습니다.
```

### Japanese — macOS このバージョンの新機能

```text
• ノッチのある MacBook では、カメラの両側にセッションと使用量が表示されます。ノッチのない Mac でも、設定の「Session island」で「Always Show」を選び、表示先を指定できます。クリックすると応答待ちのセッションが先頭に並び、副クリックすると Control Tower が開きます。
• セッションをクリックすると、作業していたアプリに戻ります。ローカルの Claude Code と Codex のセッションでは、更新されたフックで場所を特定できると、iTerm2 3.7 以降で元のタブやペインが開きます。移動先を特定できない場合は、ダッシュボードでセッションが開きます。
• 水槽では各セッションの生き物が重なりにくくなりました。読み上げを有効にすると、OpenClawに続けて話した質問ごとに回答が再生されます。
• 同じ設定を有効にすると、ノッチのない画面でもメニューバーのセッション一覧で対象のセッションを副クリックし、「Open session」を選べます。
```

## Prepared macOS 2.2.4 update text

Candidate copy for the Mac App Store. Verify the signed build and inherited
media before delivery.

### English — macOS What's New

```text
• Hear when an agent needs permission. Enable the separate permission-request sound in Settings. This includes Claude Code sessions you start yourself when Claude reports a permission prompt.
• Antigravity now distinguishes work in progress from requests waiting for your input. Cancelled or failed steps stop showing as active.
• OpenClaw health comes directly from the connected Gateway. If the latest response cannot confirm its health, AgentDeck keeps the last confirmed state.
• The Mac app hands over port 9120 to the CLI daemon more reliably when a connected device stops responding.
```

### Korean — macOS 새로운 기능

```text
• 에이전트가 권한 승인을 기다릴 때 소리로 알 수 있습니다. 설정에서 권한 요청 전용 알림음을 켜세요. 직접 실행한 Claude Code 세션도 Claude가 권한 요청을 알리면 소리가 납니다.
• Antigravity에서 작업 중인 세션과 입력을 기다리는 세션을 구분해 표시합니다. 취소되거나 실패한 단계는 진행 중 표시를 해제합니다.
• 연결된 OpenClaw Gateway에서 상태를 직접 확인합니다. 새 응답으로 상태를 확인할 수 없으면 마지막으로 확인된 상태를 유지합니다.
• 연결된 기기가 응답을 멈춰도 Mac 앱이 CLI 데몬에 포트 9120을 더 안정적으로 넘깁니다.
```

### Japanese — macOS このバージョンの新機能

```text
• エージェントが権限の承認を待っているときに、音で知らせます。設定で権限リクエスト用の通知音を有効にしてください。自分で起動した Claude Code のセッションでも、Claude が権限リクエストを報告すると通知音が鳴ります。
• Antigravity で作業中のセッションと入力待ちのセッションを区別して表示します。キャンセルまたは失敗した処理は作業中の表示から外れます。
• 接続中の OpenClaw Gateway から状態を直接取得します。最新の応答で状態を確認できない場合は、最後に確認できた状態を表示します。
• 接続機器が応答しなくなった場合も、Mac アプリから CLI デーモンへのポート 9120 の引き継ぎが安定しました。
```

## Prepared iOS 2.3.0 update text

### English — iOS What's New

```text
The 3D aquarium gives you a clearer view of the bottom. OpenClaw appears larger when there’s room and scales down as more sessions join. In 2D, residents spread out along the sand.
```

### Korean — iOS 새로운 기능

```text
3D 수족관에서 바닥 쪽이 더 잘 보입니다. 자리가 넉넉할 때는 OpenClaw가 크게 보이고, 세션이 늘면 크기가 줄어듭니다. 2D 수족관에서는 모래 위 크리처들이 서로 겹치지 않도록 간격을 조절합니다.
```

### Japanese — iOS このバージョンの新機能

```text
3D水槽の底が見やすくなりました。スペースに余裕があるときはOpenClawが大きく表示され、セッションが増えると小さくなります。2D水槽では砂の上の生き物が重なりにくいように間隔を調整します。
```

## Prepared iOS 2.2.1 update text

### English — iOS What's New

```text
• On iPhone Duo, the Dashboard adjusts to book and tabletop positions to keep attention cards clear of the fold.
• On Apple Watch, see sessions that need your input in the app, complications and Smart Stack. Tap a complication to open the matching view. Offline, the Watch can show the last saved update.
```

### Korean — iOS 새로운 기능

```text
• iPhone Duo를 책처럼 펼치거나 반쯤 접어 세워 두면 대시보드가 화면 접힘에 맞춰 배치됩니다. 입력을 기다리는 세션 카드가 접히는 부분을 피해서 표시됩니다.
• Apple Watch 앱, 컴플리케이션, 스마트 스택에서 입력 대기 세션을 확인할 수 있습니다. 컴플리케이션을 탭하면 해당 화면이 열립니다. 오프라인에서는 마지막으로 저장한 업데이트를 볼 수 있습니다.
```

### Japanese — iOS このバージョンの新機能

```text
• iPhone Duo をブックスタイルや卓上スタイルで使うと、ダッシュボードが折り目に合わせてレイアウトを調整し、入力待ちのカードが折り目に重ならないように表示します。
• Apple Watch のアプリ、コンプリケーション、スマートスタックで入力待ちのセッションを確認できます。コンプリケーションをタップすると対応する画面が開きます。オフライン時は最後に保存した更新を表示できます。
```

## Prepared macOS 2.2.3 update text

For the Mac App Store update after public macOS 2.2.2. The version reuses the
[verified macOS media](../apple/appstore-submission/macos-next/selection.json).

### English — macOS What's New

```text
• OpenCode 2.x sessions appear again with their working state and approval requests. AgentDeck updates the OpenCode observer it installed; restart OpenCode once to load it.
• Background shells and subagents in OpenCode, and background commands in Antigravity, now count as background work. A background CI watch shows as a CI wait.
• Antigravity conversations are named after their project folder.
• iDotMatrix and Timebox displays show the Antigravity creature in color.
```

### Korean — macOS 새로운 기능

```text
• OpenCode 2.x 세션이 다시 작업 상태와 승인 요청과 함께 표시됩니다. AgentDeck이 설치한 OpenCode 관찰 플러그인을 자동으로 업데이트하며, OpenCode를 한 번 다시 시작하면 적용됩니다.
• OpenCode의 백그라운드 셸과 서브에이전트, Antigravity의 백그라운드 명령이 백그라운드 작업으로 집계됩니다. 백그라운드에서 CI를 지켜보는 명령은 CI 대기로 표시됩니다.
• Antigravity 대화가 프로젝트 폴더 이름으로 표시됩니다.
• iDotMatrix와 Timebox 디스플레이에서 Antigravity 크리처가 컬러로 표시됩니다.
```

### Japanese — macOS このバージョンの新機能

```text
• OpenCode 2.x のセッションが、作業状態と承認リクエストとともに再び表示されるようになりました。AgentDeck がインストールした OpenCode 観測プラグインは自動で更新されます。OpenCode を一度再起動すると反映されます。
• OpenCode のバックグラウンドシェルとサブエージェント、Antigravity のバックグラウンドコマンドがバックグラウンド作業として集計されます。バックグラウンドで CI を監視するコマンドは CI 待ちとして表示されます。
• Antigravity の会話がプロジェクトフォルダ名で表示されるようになりました。
• iDotMatrix と Timebox のディスプレイで、Antigravity の生き物がカラーで表示されます。
```

## Prepared macOS 2.2.2 update text

For the Mac App Store draft. The localized notes cover changes since public
macOS 2.2.0. The draft uses the [verified macOS media](../apple/appstore-submission/macos-next/selection.json).

### English — macOS What's New

```text
• The Dashboard keeps showing your session creatures in the 2D aquarium while the 3D scene starts or resumes.
• Compatible devices connected over optional TLS can follow display power and dimming when you grant the device access to display state.
• The Mac App Store page brings back the aquarium preview and adds screenshots of the Dashboard, attention requests and Work.
```

### Korean — macOS 새로운 기능

```text
• 3D 수조가 열리거나 다시 표시될 때, 3D 화면이 준비될 때까지 2D 수조에서 세션 크리처를 계속 볼 수 있습니다.
• TLS로 연결한 호환 기기에 화면 상태 읽기 권한을 부여하면, 기기가 화면 켜짐·꺼짐과 밝기 조절 상태를 반영할 수 있습니다.
• Mac App Store 페이지에 수조 프리뷰가 돌아왔습니다. 대시보드, 응답 대기 상태, Work를 보여 주는 스크린샷도 보강했습니다.
```

### Japanese — macOS このバージョンの新機能

```text
• 3D 水槽の起動時や再表示時は、3D 画面の準備ができるまで、2D 水槽でセッションの生き物を確認できます。
• オプションの TLS 接続を使う対応デバイスに表示状態の読み取りを許可すると、画面のオン・オフや調光状態を反映できるようになりました。
• Mac App Store ページに水槽のプレビューが戻りました。ダッシュボード、応答待ち、Work のスクリーンショットも追加しました。
```

## Prepared macOS 2.2.0 update text

Minor milestone (Remote monitoring): promotional text and description add optional encrypted iCloud sharing. Full listing in
[metadata-2.2.0.json](../apple/appstore-submission/metadata-2.2.0.json).

### English — macOS What's New

```text
AgentDeck 2.2 lets you follow your agents from your iPhone, iPad and Apple Watch through your private iCloud.
• Turn on Remote monitoring in Settings to share encrypted work counts and attention updates. Session and allowance details are a separate choice.
• Prompts, project names, paths and credentials never leave this Mac. Stop sharing or delete remote data at any time; offline requests finish when the Mac reconnects.
• Work detail keeps confirmed message deliveries; the separate message history and graph are gone.
• The timeline shows what you typed into a Codex question, and CI waits ignore skipped or neutral checks.
This Mac must stay running and online to share new observations.
```

### Korean — macOS 새로운 기능

```text
AgentDeck 2.2에서는 개인 iCloud를 통해 iPhone, iPad, Apple Watch에서 에이전트를 확인할 수 있습니다.
• 설정에서 원격 모니터링을 켜면 암호화된 작업 수와 응답 요청을 공유합니다. 세션·사용량 정보는 별도로 선택합니다.
• 프롬프트, 프로젝트 이름, 경로, 자격 증명은 Mac 밖으로 나가지 않습니다. 언제든 공유를 중지하거나 원격 데이터를 삭제할 수 있으며, 오프라인 요청은 다시 연결되면 마무리됩니다.
• Work 상세는 확인된 메시지 전달을 유지하고, 별도 메시지 기록과 그래프는 제거했습니다.
• 타임라인은 Codex 질문에 입력한 답을 그대로 보여 주고, CI 대기는 건너뛴(skipped/neutral) 검사를 제외합니다.
새 관측을 공유하려면 Mac이 켜져 있고 온라인이어야 합니다.
```

### Japanese — macOS このバージョンの新機能

```text
AgentDeck 2.2では、プライベートなiCloudを通じてiPhone、iPad、Apple Watchからエージェントを確認できます。
• 設定でリモートモニタリングをオンにすると、暗号化した作業数と応答要求を共有します。セッションと使用量の情報は別に選択します。
• プロンプト、プロジェクト名、パス、認証情報はこのMacから出ません。共有の停止やリモートデータの削除はいつでも可能で、オフライン中の要求は再接続時に完了します。
• Workの詳細は確認済みのメッセージ配信を保持し、個別のメッセージ履歴とグラフは削除しました。
• タイムラインはCodexの質問に入力した回答を表示し、CI待ちはスキップ・ニュートラルのチェックを除外します。
新しい観測を共有するにはMacが起動しオンラインである必要があります。
```

## Prepared iOS 2.2.0 update text

Minor milestone (Remote monitoring and Apple Watch): promotional text and description replace the earlier "cloud and Watch not included" sentence. Full listing in
[metadata-2.2.0.json](../apple/appstore-submission/metadata-2.2.0.json).

### English — iOS What's New

```text
AgentDeck 2.2 adds Remote monitoring and an Apple Watch app.
• Remote tab: see your Mac's work counts, sessions and allowance through your private iCloud, even away from its network. Read-only; your Mac shares only what you allow.
• Optional attention alerts carry no prompts or project names, and Apple forwards them to a paired Watch.
• Apple Watch: an attention ring with each agent's mark, a session roster, allowance dials and four complications. A forwarded alert shows which agents are waiting.
Turn on Remote monitoring in AgentDeck for Mac first. Your Mac must stay running and online to share new observations.
```

### Korean — iOS 새로운 기능

```text
AgentDeck 2.2에 원격 모니터링과 Apple Watch 앱이 추가되었습니다.
• Remote 탭: Mac의 네트워크 밖에서도 개인 iCloud로 작업 수, 세션, 사용량을 확인합니다. 읽기 전용이며 Mac은 허용한 정보만 공유합니다.
• 선택적인 응답 요청 알림에는 프롬프트나 프로젝트 이름이 없으며, Apple이 페어링된 Watch로 전달합니다.
• Apple Watch: 에이전트별 마크가 있는 응답 링, 세션 목록, 사용량 다이얼, 컴플리케이션 4종. 전달된 알림에서 어떤 에이전트가 기다리는지 보여 줍니다.
먼저 Mac용 AgentDeck에서 원격 모니터링을 켜세요. 새 관측을 공유하려면 Mac이 켜져 있고 온라인이어야 합니다.
```

### Japanese — iOS このバージョンの新機能

```text
AgentDeck 2.2でリモートモニタリングとApple Watchアプリが加わりました。
• Remoteタブ：Macのネットワーク外でも、プライベートなiCloudで作業数、セッション、使用量を確認。読み取り専用で、Macは許可した情報だけを共有します。
• 任意の応答要求通知にはプロンプトやプロジェクト名を含まず、Appleがペアリング済みのWatchへ転送します。
• Apple Watch：エージェントごとのマーク付き応答リング、セッション一覧、使用量ダイヤル、4種類のコンプリケーション。転送された通知で待っているエージェントを表示します。
まずMac版AgentDeckでリモートモニタリングをオンにしてください。新しい観測を共有するにはMacが起動しオンラインである必要があります。
```

## Prepared macOS 2.1.1 update text

### English — macOS What's New

```text
• Open Work from the Dashboard to see which sessions need your input. Select a task to see delegates, background jobs and confirmed handoffs.
• Keep the selected task as you resize. Compact windows open the task from the list, and wider windows show the list and details side by side.
• Open Usage & Services directly from Work. Open recent messages and the graph when you need them.
```

### Korean — macOS 새로운 기능

```text
• 대시보드의 Work에서 내 응답이 필요한 세션을 먼저 확인할 수 있습니다. 작업을 선택하면 위임, 백그라운드 작업, 확인된 인계가 표시됩니다.
• 창 크기를 바꿔도 선택한 작업이 유지됩니다. 좁은 창에서는 목록에서 상세를 열고, 넓은 창에서는 목록과 상세를 나란히 봅니다.
• Work에서 사용량과 서비스 상태를 바로 열 수 있습니다. 최근 메시지와 그래프는 필요할 때 열어 확인하세요.
```

### Japanese — macOS このバージョンの新機能

```text
• ダッシュボードの Work では、対応が必要なセッションが先に表示されます。タスクを選ぶと、委任先、バックグラウンドの処理、確認済みの引き継ぎが表示されます。
• ウインドウのサイズを変えてもタスクの選択が維持されます。狭いウインドウでは一覧から詳細を開き、広いウインドウでは一覧と詳細が横に並びます。
• Work から使用量とサービスの状態を直接確認できます。最近のメッセージとグラフは必要なときに開けます。
```

## Prepared macOS 2.1.0 update text

Patch-class follow-up to 2.0; promotional text and description are unchanged from 2.0.0. Full listing in
[metadata-2.1.0.json](../apple/appstore-submission/metadata-2.1.0.json).

### English — macOS What's New

```text
AgentDeck 2.1 makes pairing, reconnection and connected displays more dependable.
• Renew the pairing token for this Mac from Pairing settings. Devices whose earlier approval was retired can ask to pair again instead of disappearing from the approval list.
• Keep custody of the pairing token consistent when the daemon hands over, and recover uncertain renewal results without renewing twice.
• Find USB displays more reliably and keep Pixoo previews in step with the configured panel scene.
• Keep Outlook and Google calendar events that use Windows time-zone names, Sunday week starts or monthly "nth weekday" rules, and fetch webcal links over HTTPS.
• Store optional evaluation API keys in the Keychain and tighten connection and input boundaries.
After updating, approve any companion that asks to pair again.
```

### Korean — macOS 새로운 기능

```text
AgentDeck 2.1에서 페어링, 재연결, 연결된 디스플레이를 더 안정적으로 개선했습니다.
• 페어링 설정에서 이 Mac의 페어링 토큰을 갱신할 수 있습니다. 이전 승인이 만료된 기기는 승인 목록에서 사라지지 않고 다시 페어링을 요청할 수 있습니다.
• 데몬이 인계될 때 페어링 토큰을 일관되게 유지하고, 갱신 결과가 불확실하면 두 번 갱신하지 않고 복구합니다.
• USB 디스플레이를 더 안정적으로 찾고, Pixoo 미리보기가 설정한 패널 장면을 따르도록 개선했습니다.
• Windows 시간대 이름, 일요일 시작 주, 매월 "n번째 요일" 규칙을 쓰는 Outlook·Google 캘린더 일정을 빠뜨리지 않고, webcal 링크를 HTTPS로 가져옵니다.
• 선택적 평가 API 키를 키체인에 저장하고 연결과 입력 경계를 강화했습니다.
업데이트 후 다시 페어링을 요청하는 기기가 있으면 승인해 주세요.
```

### Japanese — macOS このバージョンの新機能

```text
AgentDeck 2.1ではペアリング、再接続、接続ディスプレイの信頼性を向上しました。
• ペアリング設定からこのMacのペアリングトークンを更新できます。以前の承認が失効したデバイスは承認リストから消えず、再ペアリングを要求できます。
• デーモンの引き継ぎ時にペアリングトークンを一貫して保持し、更新結果が不明な場合も二重更新せずに復旧します。
• USBディスプレイの検出を改善し、Pixooプレビューが設定したパネルシーンに従うようにしました。
• Windowsタイムゾーン名、日曜始まりの週、毎月「第n曜日」ルールを使うOutlook・Googleカレンダーの予定を取りこぼさず、webcalリンクをHTTPSで取得します。
• 任意の評価用APIキーをキーチェーンに保存し、接続と入力の境界を強化しました。
更新後、再ペアリングを要求するデバイスがあれば承認してください。
```

## Prepared iOS 2.1.0 update text

Patch-class follow-up to 2.0; promotional text and description are unchanged from 2.0.0. Full listing in
[metadata-2.1.0.json](../apple/appstore-submission/metadata-2.1.0.json).

### English — iOS What's New

```text
AgentDeck 2.1 keeps your companion dashboard connected through Mac daemon changes.
• Reconnect to the selected Mac after it changes daemons or exhausts retries, while keeping an explicit Disconnect and authentication cooldown.
• When the Mac renews its pairing token, this device can ask to pair again and resume after approval.
• Tighten connection boundaries for paired sessions.
Available controls depend on the paired daemon and agent integration.
```

### Korean — iOS 새로운 기능

```text
AgentDeck 2.1에서 Mac의 데몬이 바뀌어도 동반 대시보드가 연결을 유지합니다.
• Mac이 데몬을 바꾸거나 재시도가 끝난 뒤에도 선택한 Mac에 다시 연결하며, 직접 선택한 연결 해제와 인증 대기 시간은 유지합니다.
• Mac이 페어링 토큰을 갱신하면 이 기기가 다시 페어링을 요청하고 승인 후 이어서 사용할 수 있습니다.
• 페어링된 세션의 연결 경계를 강화했습니다.
사용 가능한 제어는 연결된 데몬과 에이전트 연동에 따라 달라집니다.
```

### Japanese — iOS このバージョンの新機能

```text
AgentDeck 2.1では、Macのデーモンが切り替わってもコンパニオンダッシュボードの接続を維持します。
• Macのデーモン切り替えや再試行の終了後も選択したMacに再接続し、明示的な切断と認証の待機時間は保持します。
• Macがペアリングトークンを更新すると、このデバイスは再ペアリングを要求し、承認後に再開できます。
• ペアリングしたセッションの接続境界を強化しました。
利用可能な操作は、接続したデーモンとエージェント連携に依存します。
```

## Prepared macOS 2.0.0 update text

The owner authorized this coordinated 2.0 submission. Full version-specific
description, promotional text and release notes are in
[metadata-2.0.0.json](../apple/appstore-submission/metadata-2.0.0.json).
Historical copy below is not the selected 2.0 listing.

### English — macOS What's New

```text
AgentDeck 2.0 brings clearer session controls and a more readable local dashboard.
• Show original choices and supported one-time approvals, with accurate Attention and stale-request cleanup.
• Improve same-project session labels, selected-session routing and busy aquarium layouts.
• Expand native observation, optional CI/calendar context and supported history/settings continuity.
• Improve connection recovery and USB device detection, and harden agent integration commands while preserving custom hooks.
• Refresh the app icon and product introduction.
Refresh enabled integrations after updating; review Codex hook trust when prompted.
```

### Korean — macOS 새로운 기능

```text
AgentDeck 2.0에서 세션 제어와 로컬 대시보드를 더 명확하게 개선했습니다.
• 원래 선택지와 지원되는 일회성 승인을 표시하고, 정확한 Attention과 오래된 요청 정리를 제공합니다.
• 같은 프로젝트의 세션 이름, 선택한 세션으로의 명령 전달, 복잡한 수조 배치를 개선했습니다.
• 네이티브 관측, 선택적 CI·캘린더 정보와 지원되는 기록·설정 연속성을 확장했습니다.
• 연결 복구와 USB 기기 감지를 개선하고 사용자 지정 hooks를 유지하면서 연동 명령을 강화했습니다.
• 앱 아이콘과 제품 소개를 새롭게 정리했습니다.
업데이트 후 사용 중인 연동을 갱신하고, Codex가 요청하면 hook 신뢰 설정을 검토해 주세요.
```

### Japanese — macOS このバージョンの新機能

```text
AgentDeck 2.0ではセッション操作とローカルダッシュボードを改善しました。
• 元の選択肢と対応する一回限りの承認、正確なAttention、古い要求の整理。
• 同一プロジェクトのセッション名、選択したセッションへの操作、多数のエージェントがいる水槽表示を改善。
• ネイティブ観測、任意のCI・カレンダー情報、対応する履歴と設定の継続性を拡充。
• 接続復旧とUSB検出を改善し、カスタムhooksを保持しながら連携コマンドを強化。
• アプリアイコンと製品紹介を更新。
更新後に使用中の連携を更新し、Codexから求められた場合はhookの信頼設定を確認してください。
```

## Prepared iOS 2.0.0 update text

The owner authorized this coordinated 2.0 submission. Full version-specific
description, promotional text and release notes are in
[metadata-2.0.0.json](../apple/appstore-submission/metadata-2.0.0.json).
Historical copy below is not the selected 2.0 listing.

### English — iOS What's New

```text
AgentDeck 2.0 makes your companion dashboard clearer and more dependable.
• Read original choices and supported one-time approvals with request/session identity preserved.
• Improve Attention, session labels, crowded aquarium layouts and activity history.
• Improve discovery, reconnect recovery and stale-request cleanup. An explicit Stop Reconnecting stays stopped until you choose to retry.
• Refresh the app icon and product introduction.
Available controls depend on the paired daemon and agent integration.
```

### Korean — iOS 새로운 기능

```text
AgentDeck 2.0에서 동반 대시보드를 더 명확하고 안정적으로 개선했습니다.
• 요청과 세션의 식별자를 유지하며 원래 선택지와 지원되는 일회성 승인을 표시합니다.
• Attention, 세션 이름, 복잡한 수조 배치와 활동 기록을 개선했습니다.
• 검색·재연결과 오래된 요청 정리를 개선했습니다. 재연결 중지를 선택하면 직접 다시 시도하기 전까지 유지됩니다.
• 앱 아이콘과 제품 소개를 새롭게 정리했습니다.
사용 가능한 제어는 연결된 데몬과 에이전트 연동에 따라 달라집니다.
```

### Japanese — iOS このバージョンの新機能

```text
AgentDeck 2.0ではコンパニオンダッシュボードを改善しました。
• 要求とセッションの識別を保ち、元の選択肢と対応する一回限りの承認を表示。
• Attention、セッション名、多数のエージェントがいる水槽表示、活動履歴を改善。
• 検出、再接続、古い要求の整理を改善。再接続を停止した状態は、再試行するまで維持。
• アプリアイコンと製品紹介を更新。
利用可能な操作は、接続したデーモンとエージェント連携に依存します。
```

## Prepared macOS 1.9.5 update text

Prepared for the coordinated integration correction authorized October 30.
The October 30 19:47 UTC ASC readback shows 1.9.4 / 10001 READY_FOR_SALE with
AFTER_APPROVAL. This is a subsequent patch to that public version, not a pending
review replacement. No new review is submitted by preparing this copy. iOS copy
is unchanged.

### English — macOS What's New

```text
• Improve agent integration command handling and keep custom hooks when integrations refresh. After the native app and CLI update, review changed Codex hook trust entries when prompted.
```

### Korean — macOS 새로운 기능

```text
• 에이전트 연동 명령 처리를 강화하고 연동 갱신 시 사용자 지정 hooks를 유지하도록 개선했습니다. 앱과 CLI를 업데이트한 뒤 Codex가 요청하면 변경된 hook 명령의 신뢰 설정을 검토해 주세요.
```

### Japanese — macOS このバージョンの新機能

```text
• エージェント連携コマンドの処理を強化し、連携更新時もカスタムhooksを保持するよう改善しました。アプリとCLIの更新後、Codexから求められた場合は変更されたhookコマンドの信頼設定を確認してください。
```

## Prepared macOS 1.9.4 update text

Prepared on October 29 for the macOS-only patch after 1.9.3. On the same day the
maintainer withdrew 1.9.3 / 9801 from review, so 1.9.4 replaces it, and users
update from public 1.9.2. The first four lines in each language are new in
1.9.4. The rest repeat the 1.9.3 text below, which never reached users. This
section is candidate copy, not an upload, submission or public-release receipt.
iOS copy is unchanged. Dot remains excluded from the submitted binary.

### English — macOS What's New

```text
• Fix an unexpected quit shortly after the built-in server resumed on its usual port, for example after the AgentDeck command-line server stopped.
• Long-running background work, such as an idle teammate or a development server, now goes on standby instead of keeping a session shown as working.
• OpenCode: a stop, prompt or approval sent from a device right after OpenCode reconnects is no longer lost, and an approval that cannot be queued keeps its Allow/Deny prompt.
• Agent evaluation: open a task's review from the Work board or recent activity, and record your own verdict and note beside the AI estimate. Comparisons, judge settings and report exports are corrected.
• Keep Attention focused on sessions that are actually waiting for your response. Automatic approval reviews, ongoing processing and quoted prompts no longer create misleading attention states.
• Restore the display of genuine OpenClaw approval requests so waiting sessions remain visible.
• Keep independent Codex sessions separate, even when they share a project or sorting priority.
• Correct estimated Codex renewal dates across calendar months when a saved subscription snapshot is available after authentication expires.
• Improve local server recovery when a connection address remains temporarily reserved during reconnection.
• Improve background server startup and automatic recovery after a delayed shutdown.
```

### Korean — macOS 새로운 기능

```text
• 기본 포트에서 내장 서버가 다시 시작된 직후(예: AgentDeck 명령줄 서버가 종료된 뒤) 앱이 예기치 않게 종료되던 문제를 수정했습니다.
• 대기 중인 팀원이나 개발 서버처럼 오래 실행되는 백그라운드 작업은 이제 세션을 작업 중으로 붙잡아 두지 않고 대기 상태로 표시합니다.
• OpenCode: OpenCode가 다시 연결된 직후 기기에서 보낸 중지·프롬프트·승인이 사라지지 않으며, 대기열에 넣을 수 없는 승인도 허용/거부 프롬프트가 유지됩니다.
• 에이전트 평가: Work 보드나 최근 활동에서 작업 리뷰를 바로 열고, AI 추정 옆에 사용자 판정과 메모를 기록할 수 있습니다. 비교, 판정 모델 설정, 보고서 내보내기를 바로잡았습니다.
• 실제로 사용자의 응답을 기다리는 세션에만 주의가 필요하다고 표시하도록 개선했습니다. 자동 승인 심사, 진행 중인 처리, 인용된 질문으로 인해 잘못된 응답 대기 상태가 표시되는 문제를 수정했습니다.
• 실제 OpenClaw 승인 요청을 다시 표시해 응답을 기다리는 세션을 확인할 수 있도록 했습니다.
• 같은 프로젝트나 정렬 우선순위를 사용해도 독립적인 Codex 세션이 각각 표시되도록 수정했습니다.
• 인증이 만료된 뒤 저장된 구독 정보를 사용하는 경우, 달력상의 월 길이에 맞게 Codex 갱신 예상일을 계산하도록 수정했습니다.
• 재연결 중 연결 주소의 임시 점유가 남아 있을 때 로컬 서버가 더 빠르게 복구되도록 개선했습니다.
• 백그라운드 서버의 시작 응답성을 개선하고, 종료가 늦어져도 자동 복구가 이어지도록 수정했습니다.
```

### Japanese — macOS このバージョンの新機能

```text
• 内蔵サーバーが通常のポートで再開した直後(たとえばAgentDeckのコマンドラインサーバーが停止した後)に、アプリが予期せず終了する問題を修正しました。
• 待機中のチームメイトや開発サーバーなど長時間動くバックグラウンド作業は、セッションを作業中のままにせず、待機状態として表示するようになりました。
• OpenCode:OpenCodeの再接続直後にデバイスから送った停止・プロンプト・承認が失われなくなり、キューに入れられない承認でも許可/拒否のプロンプトが残ります。
• エージェント評価:Workボードや最近のアクティビティからタスクのレビューを直接開き、AIの推定の横に自分の判定とメモを記録できます。比較、判定モデルの設定、レポートの書き出しを修正しました。
• 実際にユーザーの応答を待っているセッションにのみ注意を促すよう改善しました。自動承認の審査、処理の継続中、引用された質問による誤った応答待ち表示を修正しました。
• 実際のOpenClaw承認要求を再び表示し、応答待ちのセッションを確認できるようにしました。
• 同じプロジェクトや並び順の優先度を使っていても、独立したCodexセッションを個別に表示するよう修正しました。
• 認証の有効期限が切れた後に保存済みの契約情報を使う場合、暦上の月の日数に合わせてCodexの更新予定日を推定するよう修正しました。
• 再接続中に接続アドレスの一時的な予約が残っている場合、ローカルサーバーがより早く復旧するよう改善しました。
• バックグラウンドでのサーバー起動時の応答性を改善し、終了処理が遅れても自動復旧を続けるよう修正しました。
```

## Submitted macOS 1.9.3 update text

Submitted with **1.9.3 / 9801** on October 27; `IN_REVIEW` at the October 28
14:13 UTC readback; withdrawn on October 29 in favour of 1.9.4, which carries
this text. Prepared for the macOS-only stability update authorized on
October 26. This section includes the October 27 handover follow-up.
The baseline is the public macOS 1.9.2 / 9401 release. iOS copy is unchanged.
Dot remains excluded from the submitted binary.

### English — macOS What's New

```text
• Keep Attention focused on sessions that are actually waiting for your response. Automatic approval reviews, ongoing processing and quoted prompts no longer create misleading attention states.
• Restore the display of genuine OpenClaw approval requests so waiting sessions remain visible.
• Keep independent Codex sessions separate, even when they share a project or sorting priority.
• Correct estimated Codex renewal dates across calendar months when a saved subscription snapshot is available after authentication expires.
• Improve local server recovery when a connection address remains temporarily reserved during reconnection.
• Improve background server startup and automatic recovery after a delayed shutdown.
```

### Korean — macOS 새로운 기능

```text
• 실제로 사용자의 응답을 기다리는 세션에만 주의가 필요하다고 표시하도록 개선했습니다. 자동 승인 심사, 진행 중인 처리, 인용된 질문으로 인해 잘못된 응답 대기 상태가 표시되는 문제를 수정했습니다.
• 실제 OpenClaw 승인 요청을 다시 표시해 응답을 기다리는 세션을 확인할 수 있도록 했습니다.
• 같은 프로젝트나 정렬 우선순위를 사용해도 독립적인 Codex 세션이 각각 표시되도록 수정했습니다.
• 인증이 만료된 뒤 저장된 구독 정보를 사용하는 경우, 달력상의 월 길이에 맞게 Codex 갱신 예상일을 계산하도록 수정했습니다.
• 재연결 중 연결 주소의 임시 점유가 남아 있을 때 로컬 서버가 더 빠르게 복구되도록 개선했습니다.
• 백그라운드 서버의 시작 응답성을 개선하고, 종료가 늦어져도 자동 복구가 이어지도록 수정했습니다.
```

### Japanese — macOS このバージョンの新機能

```text
• 実際にユーザーの応答を待っているセッションにのみ注意を促すよう改善しました。自動承認の審査、処理の継続中、引用された質問による誤った応答待ち表示を修正しました。
• 実際のOpenClaw承認要求を再び表示し、応答待ちのセッションを確認できるようにしました。
• 同じプロジェクトや並び順の優先度を使っていても、独立したCodexセッションを個別に表示するよう修正しました。
• 認証の有効期限が切れた後に保存済みの契約情報を使う場合、暦上の月の日数に合わせてCodexの更新予定日を推定するよう修正しました。
• 再接続中に接続アドレスの一時的な予約が残っている場合、ローカルサーバーがより早く復旧するよう改善しました。
• バックグラウンドでのサーバー起動時の応答性を改善し、終了処理が遅れても自動復旧を続けるよう修正しました。
```

## Historical macOS 1.9.2 update text

**9401 submitted, October 23:** the copy below was submitted with macOS
**1.9.2 / 9401** at **23:26:58 KST**, replacing the withdrawn 9301 submission.
It includes the dashboard Keychain and Settings rendering corrections.
The [submission run](https://github.com/puritysb/AgentDeck/actions/runs/39969655330)
confirmed the exact build, repository copy and `AFTER_APPROVAL` setting. The
[final readback](https://github.com/puritysb/AgentDeck/actions/runs/39969780932)
confirmed **Waiting for Review** at that checkpoint. The
[October 24 public-release receipt](../RELEASING.md#2026-10-24-macos-192-9401-public-release)
supersedes that review status: macOS 1.9.2 / 9401 is public. The historical
[submission record](../RELEASING.md#2026-10-23-macos-settings-responsiveness-replacement)
retains its original artifact and scoped runtime evidence.

Standalone Swift retains Claude status-line
observation for diagnostics but does not present its session snapshots as
current account quota or a subscription. Support for the documented interface
does not establish current-account accuracy. Session observation and the
external Node daemon's quota policy are unchanged. Earlier artifact and runtime
acceptance records do not validate this correction.

**Historical 9301 delivery:** the [upload run](https://github.com/puritysb/AgentDeck/actions/runs/39892713289)
from `7e3d3033` succeeded at **2026-10-23 03:15:06 UTC**. The package's Info.plist
confirms **1.9.2 / 9301**; strict Apple Distribution signing for `QF36NDHYHD`,
package signing and App Store/Dot exclusion checks passed. All 25 automatic
full-verification gates passed in **21m 56s**; source CI passed 13 checks and skipped
the TTGO target compile check. The
[preparation readback](https://github.com/puritysb/AgentDeck/actions/runs/39894326306)
confirmed build 9301 Valid, its exact version association, `AFTER_APPROVAL`
release and matching English, Korean, Japanese and macOS reviewer text.
Apple recorded the [submission](https://github.com/puritysb/AgentDeck/actions/runs/39894729567)
at **12:23:33 KST on October 23**, under submission
`5e08427d-e1dc-4657-933e-609e9e6cbf1f`. The
[final readback](https://github.com/puritysb/AgentDeck/actions/runs/39894803126)
confirmed **Waiting for Review** and `AFTER_APPROVAL`. This is not a public release. See the
[replacement delivery record](../RELEASING.md#macos-192-replacement-delivery-2026-10-23).

**9201 withdrawn:** at **10:55:45 KST on October 23**, the
[ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39886718986)
confirmed macOS 1.9.2 **Developer Rejected**, and the portal showed the 10:13
submission as deleted. Build **9201 remains Valid** as an uploaded artifact
but is no longer under review. See the
[Claude accuracy reassessment](../RELEASING.md#macos-192-claude-accuracy-reassessment-2026-10-23).

**Historical 9201 delivery:** see the [delivery record](../RELEASING.md#macos-192-delivery-2026-10-23)
for the earlier upload and submission evidence.
The macOS-only [upload run 39879934528](https://github.com/puritysb/AgentDeck/actions/runs/39879934528)
from source `6d1b3238` succeeded; [ASC readback](https://github.com/puritysb/AgentDeck/actions/runs/39881726973)
confirmed build **9201 Valid**. At **10:13 KST on October 23**, macOS
**1.9.2 / 9201** was submitted and entered **Waiting for Review**, replacing the
cancelled 1.9.1 / 8601 submission. The English, Korean and Japanese What's New
and macOS Review Notes then in use were saved and matched exactly after reload.
Automatic release after Apple approval was selected. This historical submission
does not contain the correction described by the replacement copy below;
**1.9.2 was not yet publicly released at that checkpoint**.
The released iOS app and its copy below are unchanged; npm 1.9.3 was
unpublished at that checkpoint.

**Earlier acceptance remains scoped to build 9101:** the installed Development app derived from Store build
9101 passed cold Shortcuts List Waiting Sessions plus Count after output
permission was allowed. A saved reference to a terminated session required
reselection without opening another session. Stale and disconnected rosters
returned explicit unavailable errors with no output, preserving the distinction
from a fresh empty waiting-session list. The earlier build accepted direct
Swift Claude status-line observations. Real-turn timeline display and
Settings/Dashboard/Connection interactions passed, and the Node owner was
restored afterward. The initial
health receipt captured source and freshness metadata, not numeric windows;
its live status-line reading already established that at least one valid
numeric window was accepted. A later session-matched Swift snapshot recorded
5-hour usage at 33% and 7-day usage at 9%. Dashboard gauge rendering remains
unverified because Claude is hidden in the user's existing Displayed providers
selection; that preference remains unchanged. Those receipts establish what the
earlier build accepted, not that the values represented current account usage;
they do not validate the replacement candidate's policy.
Notification permission and delivery to Notification Center history were
confirmed; the OS suppressed banners and sound during screen sharing. Clicking
the actual macOS notification opened the requested session's timeline. The
requested Shortcuts and notification cases passed within their recorded scope.
Earlier intermittent AgentDeck accessibility timeouts under the Node owner remain
unexplained; successful Swift-owner interactions do not resolve them.
Earlier Codex Allow/Deny and unanswered fallback passed with a native controller
under Node and the previous `2121b334` Development app; physical deck-button
acceptance is separate. See the measured scope and open gates in the
[October 23 follow-up](../RELEASING.md#macos-192-authorization-and-acceptance-follow-up-2026-10-23) before
using this copy. The collaboration view is an opt-in experiment showing observed
messages, not an inferred dependency map.

**Historical 9201 checks:** archive/package signing and the Dot gate passed.
The derivative made by replacing its signing passed comparison against the
9201 Store app. Cold Shortcuts List Waiting Sessions plus Count returned 0 in
**3.56 seconds**, launching a new app process while the Node owner stayed
running. Dashboard, Settings and return navigation passed. The earlier 9101
results retain their build scope: 9201 is not byte-identical to 9101, and full
semantic equivalence between the two builds has not been established.

### English — macOS What's New

```text
• Open a session directly from its attention notification, or use Shortcuts to list and open sessions waiting for your response.
• See observed messages between sessions in the optional experimental Collaboration view and aquarium.
• Improve Claude usage reliability in the standalone Mac app by hiding readings that cannot be verified as current account usage. Claude permission requests appear when the agent asks for approval.
• Enable optional device approvals to answer Codex requests from a connected deck. If nobody answers within 25 seconds, Codex shows its own prompt as usual.
• Strengthen local connection security and keep pairing tokens out of connection logs. Improve reconnection and protect saved conversation history from interrupted writes. Connection settings now take effect reliably, even during startup. Reduce repeated work when displaying busy timelines.
• Improve Dashboard and Settings responsiveness by removing unnecessary work. The aquarium pauses while you edit settings and resumes when you return.
• Restore T-Embed session history and improve Wi-Fi setup for USB-connected ESP32 displays. Detailed setup results depend on the display firmware.
• Fix dictated prompts addressed to OpenClaw Gateway sessions and improve delivery diagnostics.
```

### Korean — macOS 새로운 기능

```text
• 응답 요청 알림을 눌러 해당 세션을 바로 열거나, 단축어로 응답을 기다리는 세션을 조회하고 열 수 있습니다.
• 선택적으로 켜는 실험적 Collaboration 화면과 아쿠아리움에서 실제로 관측된 세션 간 메시지를 확인할 수 있습니다.
• Mac 앱을 단독으로 사용할 때 현재 계정 사용량으로 확인되지 않은 Claude 수치를 숨기도록 개선했습니다. Claude가 승인을 요청하면 대시보드에도 요청을 표시합니다.
• 설정에서 기기 승인을 활성화하면 연결된 덱에서 Codex 승인 요청에 응답할 수 있습니다. 25초 동안 응답이 없으면 Codex가 평소처럼 자체 확인창을 표시합니다.
• 로컬 연결 보안을 강화하고 연결 로그에서 페어링 토큰을 제거했습니다. 재연결을 개선하고 저장 중 중단으로 대화 기록이 손상되는 문제를 수정했습니다. 앱을 시작하는 중에도 연결 설정 변경이 안정적으로 반영됩니다. 기록이 많은 타임라인의 반복 처리도 줄였습니다.
• 대시보드와 설정 화면의 불필요한 처리를 줄였습니다. 설정을 편집하는 동안 아쿠아리움을 일시 정지하고 돌아오면 다시 이어서 표시합니다.
• T-Embed의 세션 기록 조회와 USB로 연결된 ESP32 디스플레이의 Wi-Fi 설정을 개선했습니다. 상세 설정 결과는 디스플레이 펌웨어의 지원에 따라 표시됩니다.
• OpenClaw Gateway 세션으로 지정한 음성 입력이 전달되지 않던 문제를 수정하고 전달 진단을 개선했습니다.
```

### Japanese — macOS このバージョンの新機能

```text
• 応答を求める通知から該当セッションを直接開けます。ショートカットで応答待ちのセッションを一覧表示して開くこともできます。
• 任意で有効にする実験的なCollaborationビューとアクアリウムで、実際に観測されたセッション間のメッセージを確認できます。
• Macアプリを単独で使用する際、現在のアカウント使用量として確認できないClaudeの数値を非表示にしました。Claudeが承認を求めると、ダッシュボードにも要求を表示します。
• 設定でデバイス承認を有効にすると、接続したデッキからCodexの承認要求に応答できます。25秒以内に応答がなければ、Codexが通常どおり独自の確認画面を表示します。
• ローカル接続のセキュリティを強化し、接続ログからペアリングトークンを除きました。再接続を改善し、保存中の中断による会話履歴の破損を防ぎます。起動中でも接続設定の変更が確実に反映されるようになりました。履歴の多いタイムラインで繰り返される処理も減らしました。
• ダッシュボードと設定画面の不要な処理を減らしました。設定の編集中はアクアリウムを一時停止し、戻ると再開します。
• T-Embedのセッション履歴と、USB接続したESP32ディスプレイのWi-Fi設定を改善しました。詳細な設定結果の表示には対応するディスプレイのファームウェアが必要です。
• OpenClaw Gatewayセッション宛ての音声入力が届かない問題を修正し、配信診断を改善しました。
```

---

## 🇰🇷 Korean (Additional localization)

### App Name (30자)

```
AgentDeck
```

### Subtitle (30자)

```
모든 코딩 에이전트를 한 화면에
```

### Promotional Text (170자, 심사 없이 수정 가능)

**macOS App**

```
AI 코딩 세션의 요청, 응답, 백그라운드 작업과 CI 대기를 한눈에 확인하세요.
```

**iOS App**

```
페어링된 Mac의 AI 코딩 세션, 요청, 응답과 CI 대기를 한눈에 확인하세요.
```

### Description (4000자)

**macOS App**

```
AgentDeck은 터미널 안에 갇혀 있던 코딩 에이전트(Claude Code, Codex, OpenCode, OpenClaw)를 잔잔한 화면 하나로 꺼내 놓는 실시간 모니터링 & 평가 앱입니다. 제출 앱에 내장된 샌드박스 Swift daemon이 세션 감시, 훅 이벤트, 로컬 네트워크 페어링을 로컬에서 직접 처리합니다.

"Stop Chatting. Start Steering."

조종은 당신의 터미널에서 — 관찰과 판단은 AgentDeck에서. 세션 여러 개를 병렬로 돌려도 지금 누가 일하고 있는지, 누가 답을 기다리는지 한눈에 보입니다. 세션 진행 상태 · 호출한 도구 · 토큰 사용량 · 평가 점수가 화면 하나에 다 들어오니, 황색 신호가 켜지는 순간에만 돌아오면 됩니다.

— 주요 기능 —

• 실시간 세션 모니터링
Claude Code 훅, opt-in Codex lifecycle 훅, OpenCode 로컬 서버 이벤트, OpenClaw Gateway 이벤트를 터레리움 UI로 렌더링. 세션마다 크리처가 헤엄치며, 처리 중이거나 답을 기다리는 상태가 즉시 보입니다.

• iPad/iPhone 컴패니언 (무료)
Bonjour 자동 발견 + QR 페어링. Mac에서 돌아가는 세션을 침대 머리맡 iPad에서도 그대로 지켜보세요.

• APME 에이전트 성능 평가
각 에이전트 턴을 카테고리별 루브릭으로 채점. 기본 Apple Intelligence Foundation Models 백엔드는 온디바이스·무료이며 네트워크를 쓰지 않습니다. 사용자가 직접 엔드포인트를 지정하는 opt-in 원격 백엔드(Anthropic API, OpenAI 호환 서버, MLX 로컬 서버)도 선택할 수 있으며, 이 경우에만 평가 대상 턴 내용이 사용자가 고른 엔드포인트로 전송됩니다.

• Device Preview 갤러리
하드웨어 없이도 Stream Deck+, e-ink, ESP32 보드, LED 매트릭스, iPad, TUI 등 앱 내장 프리뷰를 확인하세요. 지원하는 모든 서피스를 실시간 프리뷰로: https://puritysb.github.io/AgentDeck/

• OpenClaw Gateway 네이티브 연동
OpenClaw Gateway를 로컬에서 실행 중이면 자동으로 operator 클라이언트로 페어링. 세션 목록, 모델 카탈로그, 도구 승인 요청을 직접 처리.

• Claude Code Hook 옵션 설치
첫 실행 시 자동 설치하지 않습니다. 설정에서 "Enable Claude Code Hooks…" 버튼을 누르고 ~/.claude/settings.json을 직접 선택해야 훅이 등록됩니다. 언제든 제거 가능.

• 음성 입력 (제로 셋업)
Apple on-device 음성 인식(SFSpeechRecognizer)으로 음성 → 텍스트 → 에이전트 전송. 추가 설치 없이 작동하며, 녹음은 기기를 떠나지 않습니다.

— 하드웨어 연동 (선택 사항) —

• Ulanzi D200H Deck Dock (Ulanzi Studio 플러그인)
• Divoom Pixoo 매트릭스 디스플레이 (Wi-Fi)
• Divoom Timebox Mini / iDotMatrix (Bluetooth LE)
• 지원 ESP32 스테이터스 디스플레이 (USB 시리얼 모니터링 및 Wi-Fi 프로비저닝)
• Elgato Stream Deck+ (Elgato 소프트웨어 + AgentDeck 플러그인 필요)

하드웨어가 없어도 핵심 기능은 그대로 — 맨 Mac 한 대로 바로 시작할 수 있습니다.

— 프라이버시 & 보안 —

• 기본 동작과 평가 데이터는 기기에 보관. 사용자가 직접 켠 선택 연동만 해당 로컬 서비스 또는 API와 통신합니다.
• 음성 녹음은 Apple on-device 인식으로 처리, 네트워크 사용 안 함.
• App Sandbox 완전 준수 (Apple Review Guideline 2.5.2).
• 로컬 WebSocket(포트 9120)은 이 기기 또는 같은 Wi-Fi의 페어링된 iPad 컴패니언 연결만 허용. 외부 접근 없음.
• Claude Code 훅 설치는 사용자 명시적 동의 + security-scoped bookmark 기반.

— 시스템 요구사항 —

• macOS 26 이상
• iOS 17 / iPadOS 17 이상
• Apple Silicon 또는 Intel Mac (온디바이스 Foundation Models 평가는 지원되는 Apple Silicon Mac 필요)

AgentDeck은 별도 AgentDeck 실행 파일 없이 Device Preview, iPad 페어링, 음성 입력, APME 리포트, 선택 하드웨어 상태 출력을 제공합니다. Claude Code/Codex 훅이나 OpenCode/OpenClaw 연동을 사용자가 켜면 이미 실행 중인 세션 이벤트가 표시됩니다.

— 비관계 고지 & 상표 —

AgentDeck은 독립적인 프로젝트이며 Anthropic, OpenAI, Google, SST, Corsair/Elgato, DIVOOM, Ulanzi, Waveshare 및 언급된 기타 제3자와 제휴, 후원, 또는 승인 관계가 없습니다. Claude™, Claude Code™, Codex™, Stream Deck®, Pixoo® 등 모든 상표는 각 소유자의 자산입니다. 자세한 상표 고지와 오픈소스 라이선스: https://github.com/puritysb/AgentDeck/blob/master/ATTRIBUTION.md
```

**iOS App**

```
AgentDeck(iOS)는 Mac에서 실행 중인 AgentDeck과 페어링해, 돌아가는 세션을 실시간으로 그대로 보여주는 컴패니언 앱입니다. 라이브 세션에는 같은 Wi-Fi의 Mac이 필요하지만, 내장 Device Preview는 Mac 없이도 바로 둘러볼 수 있습니다.

"Stop Chatting. Start Steering."

Mac에서 Claude Code 등 AI 에이전트를 돌리는 동안, 세션 진행 상태 · 호출한 도구 · 토큰 사용량 · 평가 점수 같은 핵심 정보를 iPad·iPhone 화면에서 실시간으로 확인하세요. 자리를 옮겨도 필요한 순간을 놓치지 않습니다.

— 주요 기능 —

• 실시간 세션 모니터링
Mac의 Claude Code 훅, opt-in Codex lifecycle 훅, OpenCode 로컬 서버 이벤트, OpenClaw Gateway 이벤트를 터레리움 UI로 렌더링. 세션마다 크리처가 헤엄치며, 처리 중이거나 답을 기다리는 상태가 즉시 보입니다.

• Mac 페어링 (무료)
Bonjour 자동 발견 + QR 페어링. Mac에서 돌아가는 세션을 침대 머리맡 iPad에서도 그대로 지켜보세요.

• APME 평가 점수 열람
Mac에서 계산된 에이전트 턴 평가 점수를 카테고리별 루브릭과 함께 확인. 평가 자체는 Mac에서 수행되며, iOS 앱은 결과를 표시만 합니다.

• OpenClaw Gateway 상태 미러링
Mac에 페어링된 OpenClaw Gateway의 세션 목록·모델 카탈로그·도구 승인 요청 상태를 읽기 전용으로 확인.

• 하드웨어 상태 미러링
Ulanzi D200H, 지원 ESP32 보드, Divoom Pixoo/Timebox Mini, iDotMatrix 등 Mac에 연결된 하드웨어의 상태를 읽기 전용으로 확인. Mac이 없을 때도 내장 Device Preview에서 기기·에이전트·상태·세션 수를 바꿔 합성 화면을 확인할 수 있습니다. 음성 입력, Claude Code 훅 설치, 하드웨어 직접 제어는 Mac 앱 전용 기능입니다.

— 프라이버시 & 보안 —

• 이 앱 자체는 데이터를 수집하지 않으며, 같은 Wi-Fi의 페어링된 Mac과만 통신합니다.
• App Sandbox 완전 준수 (Apple Review Guideline 2.5.2).
• 로컬 네트워크 접근은 Mac 탐색·페어링 전용이며, 외부 서버와 통신하지 않습니다.

— 시스템 요구사항 —

• iOS 17 / iPadOS 17 이상
• 같은 Wi-Fi 네트워크의 Mac에서 AgentDeck이 실행 중이어야 함

— 비관계 고지 & 상표 —

AgentDeck은 독립적인 프로젝트이며 Anthropic, OpenAI, Google, SST, Corsair/Elgato, DIVOOM, Ulanzi, Waveshare 및 언급된 기타 제3자와 제휴, 후원, 또는 승인 관계가 없습니다. Claude™, Claude Code™, Codex™, Stream Deck®, Pixoo® 등 모든 상표는 각 소유자의 자산입니다. 자세한 상표 고지와 오픈소스 라이선스: https://github.com/puritysb/AgentDeck/blob/master/ATTRIBUTION.md
```

### Keywords (100자, 쉼표로 구분, 공백 무관)

```
claude code,ai,agent,dashboard,stream deck,monitoring,apme,openclaw,codex,ipad,companion,developer
```

### What's New (v1.9.1)

**macOS App**

```
• 초기 설정과 연결 복구 흐름을 다듬었습니다.
• 기기 화면의 백그라운드 작업 개수와 상태 표시를 개선했습니다.
• 앱 시작 시 일부만 알려진 세션 평가 비용을 보존하고 불필요한 재계산을 줄였습니다.
• 크리처별 타임라인 필터를 수정하고, 화면별 기록 탐색과 기기 제어 대상 선택을 분리했습니다.
```

**iOS App**

```
• 초기 설정, Mac 선택과 QR 페어링의 복구 흐름을 개선했습니다.
• 백그라운드 작업 표시의 일관성을 다듬었습니다.
• 크리처별 타임라인 필터를 수정하고, 화면별 기록 탐색과 기기 제어 대상 선택을 분리했습니다.
```

### What's New (v1.9.0)

**macOS App**

```
• 처음 시작할 때 수족관 모양과 사용할 에이전트를 선택하고, 필요한 연결만 설정할 수 있습니다. 설정은 언제든 건너뛰거나 다시 열 수 있습니다.
• 에이전트 캐릭터 주위를 도는 작은 친구들이 백그라운드 작업과 완료 상태를 보여줍니다.
• 세션 구분, 타임라인 중복, 재연결과 페어링 복구를 개선했습니다.
• 선택형 픽셀 디스플레이의 장면과 표정을 개선했습니다.
```

**iOS App**

```
• 새 시작 화면에서 수족관 모양을 선택하고 Mac 검색, 승인 또는 QR 페어링으로 연결할 수 있습니다. 오프라인 미리보기도 제공됩니다.
• 페어링된 Mac이 전달한 백그라운드 작업을 에이전트 주위를 도는 작은 친구들로 표시합니다.
• 재연결, 세션 구분과 타임라인 중복 표시를 개선했습니다.
```

### What's New (v1.7.0)

**macOS App**

```
• Hermes 세션을 수족관과 기기 미리보기에서 새로운 인어 캐릭터로 표시합니다. 연결된 세션은 읽기 전용입니다.
• Codex·OpenCode·Kiro 세션 관찰과 재연결을 개선했습니다. Codex 설정 시 기존 사용자 설정을 더 안전하게 보존합니다.
• Codex 사용 한도를 소진한 경우 구매한 크레딧 잔액을 표시합니다.
• OpenClaw의 한 실행에 속한 도구 활동을 하나의 타임라인 항목으로 묶습니다.
• USB 연결 ESP32의 Wi-Fi 업데이트 전환과 픽셀 디스플레이 표시를 개선했습니다.
```

**iOS App**

```
• 페어링된 Mac에서 전달받은 Hermes 세션을 새로운 인어 캐릭터로 표시합니다.
• Codex 구매 크레딧 잔액과 정리된 OpenClaw 타임라인을 표시합니다.
• 세션 상태 표시와 기기 미리보기를 개선했습니다.
```

### What's New (v1.4.0)

**macOS App**

```
• z.ai GLM Coding Plan 사용량을 추가했습니다. 크레딧 사용량과 MCP 도구 호출량을 구분해 표시합니다.
• Codex 관찰 설정에 오류 원인 안내, 재시도, 파일 재선택을 추가했습니다. 기존에 활성화된 훅 설정과 함께 사용할 수 있으며, 충돌하는 설정은 이유를 안내합니다.
• 계정 사용량 갱신을 개선했습니다. z.ai 키를 바꾸면 대시보드 서비스를 재시작하지 않고 이전 계정의 표시를 지웁니다.
• 세션 순서, 기기 연결 조정, 실시간 미리보기의 사용량 표시와 배치를 개선했습니다.
```

**iOS App**

```
• 연결된 Mac에서 받은 z.ai GLM Coding Plan 사용량을 표시합니다. 크레딧 사용량과 MCP 도구 호출량을 구분합니다.
• 기기 미리보기의 공급자 로고, 사용량 항목, 여러 공급자가 함께 있는 덱 화면과 원형 화면 배치를 개선했습니다.
• 연결된 Mac의 사용량 갱신과 세션 순서를 더 일관되게 표시합니다.
```

### What's New (v1.2.0, macOS — 심사 수정 문구)

```
• 기기 페어링: QR 코드를 스캔할 수 없는 기기가 연결을 시도하면 이제 '기기 페어링' 창에 나타나고, 하나씩 승인하거나 거절할 수 있습니다. 승인은 그 기기 하나에만 적용되며, 아무 조치가 없으면 기본값은 여전히 거절입니다.
• Desktop Codex 세션이 내장 데몬에서도 AgentDeck의 다른 화면과 일치하는 고유 배지를 답니다.
• 각 Mac이 일관된 네트워크 식별자를 광고해, 한 네트워크에 여러 대의 Mac이 깔끔하게 공존합니다.
• 수정: 데몬이 소수점 타임스탬프를 보내도 페어링된 모바일 컴패니언의 세션 목록이 유지됩니다.
```

### What's New (v1.1.0, macOS — 제출 문구)

```
Mac 앱의 독립 실행형 데몬을 크게 확장했습니다.

• 저전력 리더가 Node.js 없이 Feed를 동기화하고 오프라인 선택을 전달할 수 있습니다
• 중단된 펌웨어 다운로드를 이어받고, 설치된 버전이 확인된 뒤에만 업데이트를 완료 처리합니다
• Surface 연결마다 허용된 이벤트와 명령 범위를 협상하고 검증합니다
• 모든 업데이트 데이터는 Mac의 앱 컨테이너 안에만 저장됩니다

기존 대시보드와 페어링 방식은 그대로 호환됩니다.
```

### What's New (v1.0.6, macOS — 제출 문구)

```
피드백 흐름과 안정성을 개선했습니다.

• 충분히 사용한 뒤 Apple의 기본 평점 창을 통해 바로 의견을 남길 수 있습니다
• 설정에 App Store 평가 및 리뷰 페이지 링크를 추가했습니다
• 사용 일수 판단은 기기에만 저장되며 세션·프로젝트 정보는 수집하거나 전송하지 않습니다
• 안정성 개선

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (v1.0.6, iOS — 제출 문구)

```
피드백 흐름과 안정성을 개선했습니다.

• 충분히 사용한 뒤 Apple의 기본 평점 창을 통해 바로 의견을 남길 수 있습니다
• 설정에 App Store 평가 및 리뷰 페이지 링크를 추가했습니다
• 사용 일수 판단은 기기에만 저장되며 세션·프로젝트 정보는 수집하거나 전송하지 않습니다
• 안정성 개선

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (v1.0.5, macOS — 제출 문구)

```
페어링과 대시보드 안정성을 개선했습니다.

• 대시보드 서비스가 재시작되거나 전환되어도 한 Mac에서 일관된 페어링 ID 유지
• 페어링된 iPhone·iPad·하드웨어 대시보드가 인증을 잃지 않고 재연결
• 로컬 네트워크 탐색에서 페어링 자격증명을 노출하지 않는 보안 설계 유지
• 페어링되지 않은 기기의 인증 오류 안내 개선
• 안정성 개선

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (v1.0.5, iOS — 제출 문구)

```
연결과 페어링 안정성을 개선했습니다.

• Mac에 페어링이 필요하면 일반 연결 오류 대신 “Unauthorized”와 해결 방법을 명확히 표시
• 페어링된 Mac은 대시보드 서비스가 재시작되거나 전환되어도 페어링을 유지
• 로컬 네트워크 탐색에서 페어링 자격증명을 노출하지 않는 보안 설계 유지
• 안정성 개선

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (v1.0.4, macOS — 보안 강화, #145)

```
로컬 네트워크 보안 강화.

• 페어링 토큰이 더 이상 네트워크에서 조회되지 않습니다 — 기기 연결은 QR 페어링으로 진행됩니다
• 페어링되지 않은 네트워크 연결은 모두 차단됩니다 (이 Mac의 앱은 영향 없음)
• 페어링된 기기가 재연결·네트워크 변경 후에도 페어링을 유지합니다
• 데몬이 재시작 후 포트를 되찾지 못하던 문제 수정
• 안정성 개선

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (v1.0.4, iOS — 페어링 변경 동반)

```
연결·페어링 개선.

• 보안 강화: Mac 연결에 QR 페어링을 사용합니다 (Mac 자동 검색은 그대로 동작합니다)
• 한 번 페어링하면 유지됩니다 — 재연결할 때 다시 스캔하지 않아도 됩니다
• 안정성 개선

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (v1.0.2, macOS — 유지보수)

> 1.0.1이 공개된 적 없고 1.0.0이 라이브라, 1.0.0→1.0.2로 올라오는 사용자가 받는 1.0.1+1.0.2 수정을 합침 (App Store Swift 앱 실제 포함 항목만; ESP32 시리얼 등 CLI 전용 제외). 2026-07-24 심사 제출된 실제 문구.

```
안정성 개선 업데이트.

• 대시보드가 실행 시 내장 데몬에 안정적으로 연결됩니다
• 라이브 세션 화면의 드문 크래시 수정
• 텍스트 디코딩 버그로 비어 보이던 Codex 사용량 게이지 복구
• 관찰 중인 Codex·OpenCode·Antigravity 세션이 타임라인에서 사라지던 문제 수정

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (v1.0.2, iOS — 심사 대응 빌드)

```
연결 화면 안정성 개선.

• Mac 검색이 끝난 뒤 로딩 표시가 계속 돌던 문제 수정
• Mac을 찾지 못하면 명확한 종료 상태와 다시 검색 버튼 표시
• Mac 없이도 둘러볼 수 있는 내장 Device Preview 추가

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (v1.0.1, macOS — 유지보수)

```
안정성 개선 업데이트 — 첫 출시 이후의 신뢰성 수정입니다.

• 대시보드가 내장 데몬에 간헐적으로 연결되지 않던 문제 수정
• 세션 화면의 드문 크래시 수정
• 연결된 모든 서피스에서 디스플레이 절전 동작 일관화
• Codex 사용량 게이지 복구(텍스트 디코딩 버그로 비어 보이던 문제)
• 연결된 ESP32 시리얼 포트가 멈췄을 때 복구 안정성 향상

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (v1.0.1, iOS — 1.0.0 심사 통과 후 배포)

```
안정성 개선 업데이트.

• 페어링된 Mac의 화면이 켜져 있는 동안 iPad·iPhone 화면도 꺼지지 않아 실시간 상태가 계속 보입니다

피드백은 언제든 환영합니다: admin@foundby.kr
```

### What's New (for v1.0.0, 4000자)

**macOS App**

```
🎉 AgentDeck, 첫 App Store 출시 — 모든 코딩 에이전트를 한 화면에.

핵심 기능:
• Mac + iPad 동시 페어링 (Bonjour 자동 + QR 백업)
• Claude Code + opt-in Codex/OpenClaw 세션 실시간 모니터링
• APME 에이전트 성능 평가 (Apple Intelligence on-device)
• Swift 앱 내장 Device Preview 17개 디스플레이 갤러리
• OpenClaw Gateway 네이티브 연동 (self-gen Ed25519 identity + Keychain)
• 음성 입력 (Apple SFSpeech on-device, 추가 설치 없음)
• ESP32 Wi-Fi 프로비저닝 & Pixoo 매트릭스 관리 인앱 시트
• 첫 실행 3-pane 온보딩

피드백 환영: admin@foundby.kr
```

**iOS App**

```
🎉 AgentDeck iOS 컴패니언, 첫 App Store 출시

핵심 기능:
• Mac과 iPad/iPhone 동시 페어링 (Bonjour 자동 + QR 백업)
• Claude Code + opt-in Codex/OpenClaw 세션 실시간 모니터링 (Mac에서 릴레이)
• Mac에서 계산된 APME 평가 점수 열람
• OpenClaw Gateway 상태 읽기 전용 미러링
• ESP32/Pixoo/Timebox/D200H 하드웨어 상태 읽기 전용 미러링

같은 Wi-Fi의 Mac에서 AgentDeck이 실행 중이어야 동작합니다.

피드백 환영: admin@foundby.kr
```

---

## 🇯🇵 Japanese (Additional localization)

### App Name (30字)

```
AgentDeck
```

### Subtitle (30字)

```
エージェントを、静かな1画面に
```

### Promotional Text (170字, 審査なしで編集可能)

**macOS App**

```
AIコーディングセッションのリクエスト、応答、バックグラウンドタスクとCI待機をひと目で確認。
```

**iOS App**

```
ペアリングしたMacのAIコーディングセッション、リクエスト、応答とCI待機をひと目で確認。
```

### Description (4000字)

**macOS App**

```
AgentDeckは、ターミナルに閉じ込められていたコーディングエージェント（Claude Code、Codex、OpenCode、OpenClaw）を、静かな1つの画面に連れ出すリアルタイムモニタリング&評価アプリです。提出されたアプリに内蔵されたサンドボックス化されたSwift daemonが、セッション監視・フックイベント・ローカルネットワークペアリングをローカルで直接処理します。

"Stop Chatting. Start Steering."

操縦はあなたのターミナルで — 観察と判断はAgentDeckで。複数のセッションを並行して走らせても、いま誰が働いていて、誰が答えを待っているのかがひと目でわかります。セッションの進行状況・呼び出したツール・トークン使用量・評価スコアが1画面にまとまるので、琥珀色の合図が灯った瞬間だけ戻ればいい。

— 主な機能 —

• リアルタイムセッションモニタリング
Claude Codeフック、オプトインのCodexライフサイクルフック、OpenCodeのローカルサーバーイベント、OpenClaw GatewayイベントをテラリウムUIとしてレンダリング。セッションごとにクリーチャーが泳ぎ、処理中か応答待ちかが一目でわかります。

• iPad/iPhoneコンパニオン（無料）
Bonjour自動検出 + QRペアリング。Macで動いているセッションを、ベッドサイドのiPadからもそのまま見守れます。

• APMEエージェントパフォーマンス評価
各エージェントターンをカテゴリ別ルーブリックで採点。デフォルトのApple Intelligence Foundation Modelsバックエンドはオンデバイス・無料でネットワークを使用しません。ユーザーが自身のエンドポイントを指定するオプトインのリモートバックエンド（Anthropic API、OpenAI互換サーバー、ローカルMLXサーバー）も選択可能で、この場合のみ評価対象のターン内容がユーザーが選んだエンドポイントに送信されます。

• デバイスプレビューギャラリー
ハードウェアがなくても、Stream Deck+、e-ink、ESP32ボード、LEDマトリクス、iPad、TUIなどアプリ内蔵のプレビューを確認できます。対応するすべてのサーフェスをライブプレビューで: https://puritysb.github.io/AgentDeck/

• OpenClaw Gatewayネイティブ連携
OpenClaw Gatewayがローカルで実行中であれば自動的にオペレータークライアントとしてペアリング。セッション一覧、モデルカタログ、ツール承認リクエストを直接処理します。

• Claude Codeフックのオプトインインストール
初回起動時に自動インストールはされません。設定で「Enable Claude Code Hooks…」ボタンを押し、~/.claude/settings.jsonを明示的に選択する必要があります。いつでも削除可能です。

• 音声入力（ゼロセットアップ）
Appleのオンデバイス音声認識（SFSpeechRecognizer）で、音声→テキスト→エージェント送信。追加インストール不要で動作し、録音がデバイスから外に出ることはありません。

— ハードウェア連携（任意） —

• Ulanzi D200H Deck Dock（Ulanzi Studioプラグイン）
• Divoom Pixoo マトリックスディスプレイ（Wi-Fi）
• Divoom Timebox Mini / iDotMatrix（Bluetooth LE）
• 対応ESP32ステータスディスプレイ（USBシリアルモニタリング＆Wi-Fiプロビジョニング）
• Elgato Stream Deck+（Elgatoソフトウェア + AgentDeckプラグインが必要）

ハードウェアがなくても、コア機能はそのまま — Mac1台ですぐに始められます。

— プライバシー＆セキュリティ —

• 基本動作と評価データはデバイス内に保存。ユーザーが明示的に有効化した連携のみが、該当のローカルサービスまたはAPIと通信します。
• 音声録音はApple のオンデバイス認識で処理され、ネットワークは使用しません。
• App Sandboxに完全準拠（Apple Review Guideline 2.5.2）。
• ローカルWebSocket（ポート9120）は、同一デバイスまたは同一Wi-Fi上のペアリング済みiPadコンパニオン接続専用。外部からのアクセスはありません。
• Claude Codeフックのインストールには、ユーザーの明示的な同意とセキュリティスコープ付きブックマークが必要です。

— システム要件 —

• macOS 26以降
• iOS 17 / iPadOS 17以降
• Apple SiliconまたはIntel Mac（オンデバイスFoundation Models評価には対応するApple Silicon Macが必要）

AgentDeckは、別途AgentDeck実行ファイルなしで、デバイスプレビュー、iPadペアリング、音声入力、APMEレポート、任意のハードウェアステータス表示を提供します。Claude Code/Codexフックや OpenCode/OpenClaw連携をユーザーが有効にすると、既存のセッションイベントが表示されます。

— 非提携表示・商標について —

AgentDeckは独立したプロジェクトであり、Anthropic、OpenAI、Google、SST、Corsair/Elgato、DIVOOM、Ulanzi、Waveshare、その他言及される第三者と提携・後援・承認関係はありません。Claude™、Claude Code™、Codex™、Stream Deck®、Pixoo® など、すべての商標は各所有者の資産です。詳細な商標表記とオープンソースライセンス: https://github.com/puritysb/AgentDeck/blob/master/ATTRIBUTION.md
```

**iOS App**

```
AgentDeck（iOS）は、Macで動作するAgentDeckとペアリングし、動いているセッションをそのままリアルタイムに映し出すコンパニオンアプリです。ライブセッションには同一Wi-Fi上のMacが必要ですが、内蔵Device PreviewはMacなしでもすぐに確認できます。

"Stop Chatting. Start Steering."

MacでClaude CodeなどのAIエージェントを走らせている間、セッションの進行状況・呼び出したツール・トークン使用量・評価スコアといった重要な情報を、iPad・iPhone画面でリアルタイムに確認できます。席を離れても、呼ばれた瞬間を見逃しません。

— 主な機能 —

• リアルタイムセッションモニタリング
MacのClaude Codeフック、オプトインのCodexライフサイクルフック、OpenCodeのローカルサーバーイベント、OpenClaw GatewayイベントをテラリウムUIとしてレンダリング。セッションごとにクリーチャーが泳ぎ、処理中か応答待ちかが一目でわかります。

• Macペアリング（無料）
Bonjour自動検出 + QRペアリング。Macで動いているセッションを、ベッドサイドのiPadからもそのまま見守れます。

• APME評価スコアの閲覧
Macで計算されたエージェントターンの評価スコアを、カテゴリ別ルーブリックとともに確認できます。評価自体はMac側で実行され、iOSアプリは結果を表示するのみです。

• OpenClaw Gatewayステータスのミラーリング
MacにペアリングされたOpenClaw Gatewayのセッション一覧・モデルカタログ・ツール承認リクエストの状態を読み取り専用で確認できます。

• ハードウェアステータスのミラーリング
Ulanzi D200H、対応ESP32ボード、Divoom Pixoo/Timebox Mini、iDotMatrixなど、Macに接続されたハードウェアの状態を読み取り専用で確認できます。Macがない場合も、内蔵Device Previewでデバイス・エージェント・状態・セッション数を切り替えて合成画面を確認できます。音声入力、Claude Codeフックのインストール、ハードウェアの直接制御はMacアプリ専用です。

— プライバシー＆セキュリティ —

• このアプリ自体はデータを収集せず、同一Wi-Fi上のペアリング済みMacとのみ通信します。
• App Sandboxに完全準拠（Apple Review Guideline 2.5.2）。
• ローカルネットワークへのアクセスは、Macの検出・ペアリング専用であり、外部サーバーとは通信しません。

— システム要件 —

• iOS 17 / iPadOS 17以降
• 同一Wi-Fiネットワーク上のMacでAgentDeckが実行中であること

— 非提携表示・商標について —

AgentDeckは独立したプロジェクトであり、Anthropic、OpenAI、Google、SST、Corsair/Elgato、DIVOOM、Ulanzi、Waveshare、その他言及される第三者と提携・後援・承認関係はありません。Claude™、Claude Code™、Codex™、Stream Deck®、Pixoo® など、すべての商標は各所有者の資産です。詳細な商標表記とオープンソースライセンス: https://github.com/puritysb/AgentDeck/blob/master/ATTRIBUTION.md
```

### Keywords (100字, カンマ区切り, 空白は無視)

```
claude code,ai,エージェント,ダッシュボード,stream deck,monitoring,apme,openclaw,codex,ipad,developer
```

### What's New (v1.9.1)

**macOS App**

```
• 初回設定と接続の復旧フローを改善しました。
• デバイス画面のバックグラウンドタスク数と状態表示を改善しました。
• 起動時に一部だけ判明している評価コストを保持し、不要な再計算を減らしました。
• クリーチャー別の履歴フィルターを修正し、画面ごとの履歴閲覧とデバイスの操作対象を分離しました。
```

**iOS App**

```
• 初回設定、Macの選択、QRペアリングの復旧フローを改善しました。
• バックグラウンドタスク表示の一貫性を改善しました。
• クリーチャー別の履歴フィルターを修正し、画面ごとの履歴閲覧とデバイスの操作対象を分離しました。
```

### What's New (v1.9.0)

**macOS App**

```
• 初回設定で水槽の見た目と使うエージェントを選び、必要な連携だけを設定できます。設定はスキップでき、後から開き直せます。
• エージェントの周りを回る小さな仲間が、バックグラウンドタスクと完了状態を表示します。
• セッションの識別、タイムラインの重複、再接続とペアリングの復旧を改善しました。
• オプションのピクセルディスプレイのシーンと表情を改善しました。
```

**iOS App**

```
• 新しい初回設定で水槽の見た目を選び、Macの検索、承認またはQRペアリングで接続できます。オフラインプレビューも利用できます。
• ペアリングしたMacから受け取ったバックグラウンドタスクを、エージェントの周りを回る小さな仲間で表示します。
• 再接続、セッションの識別とタイムラインの重複表示を改善しました。
```

### What's New (v1.7.0)

**macOS App**

```
• Hermesのセッションを水槽とデバイスプレビューに新しい人魚のキャラクターで表示します。セッションの表示は読み取り専用です。
• Codex、OpenCode、Kiroのセッション監視と再接続を改善しました。Codexの設定時に既存のユーザー設定をより安全に保持します。
• Codexの利用枠を使い切った際に、購入済みクレジットの残高を表示します。
• OpenClawの同じ実行に属するツールの動作を一つのタイムライン項目にまとめます。
• USB接続のESP32をWi-Fi更新に切り替える処理と、ピクセルディスプレイの表示を改善しました。
```

**iOS App**

```
• ペアリングしたMacから受信したHermesのセッションを、新しい人魚のキャラクターで表示します。
• Codexの購入済みクレジット残高と、整理されたOpenClawタイムラインを表示します。
• セッション状態の表示とデバイスプレビューを改善しました。
```

### What's New (v1.4.0)

**macOS App**

```
• z.ai GLM Coding Planの使用量を追加しました。クレジット使用量とMCPツール呼び出し数を区別して表示します。
• Codexの監視設定に、エラー理由の表示、再試行、ファイルの再選択を追加しました。有効な既存のフック設定と共存し、設定の競合時には理由を表示します。
• アカウント使用量の更新を改善しました。z.aiのキーを変更すると、ダッシュボードサービスを再起動せずに以前のアカウントの表示を消去します。
• セッション順序、デバイス接続の調整、ライブプレビューの使用量表示とレイアウトを改善しました。
```

**iOS App**

```
• ペアリングしたMacから受信したz.ai GLM Coding Planの使用量を表示します。クレジット使用量とMCPツール呼び出し数を区別します。
• デバイスプレビューのプロバイダーマーク、使用量ラベル、複数プロバイダーのデッキ配置、円形画面のレイアウトを改善しました。
• ペアリングしたMacの使用量更新とセッション順序を、より一貫して表示します。
```

### What's New (v1.2.0, macOS — 審査修正文言)

```
• デバイスをペアリング: QRコードをスキャンできないデバイスが接続を試みると、「デバイスをペアリング」ウィンドウに表示され、1台ずつ承認または却下できます。承認はそのデバイスだけに適用され、何もしなければデフォルトは引き続き拒否です。
• Desktop Codex セッションが内蔵デーモンでも、AgentDeckのほかの画面と一致する固有のバッジを表示します。
• 各Macが一貫したネットワーク識別子をアドバタイズし、1つのネットワークで複数のMacが共存できます。
• 修正: デーモンが小数点付きタイムスタンプを送信しても、ペアリング済みモバイルコンパニオンのセッション一覧が表示され続けます。
```

### What's New (v1.1.0, macOS — 提出文言)

```
Macアプリのスタンドアロンデーモンを大幅に拡張しました。

• 低消費電力リーダーがNode.jsなしでFeedを同期し、オフラインの選択を送信できます
• 中断したファームウェアのダウンロードを再開し、インストール済みバージョンの確認後にのみ更新を完了します
• Surface接続ごとに許可されたイベントとコマンドの範囲をネゴシエートして検証します
• 更新データはすべてMacのApp Container内だけに保存されます

既存のダッシュボードとペアリング方式は引き続き互換です。
```

### What's New (v1.0.6, macOS — 提出文言)

```
フィードバック導線と安定性を改善しました。

• 十分に利用した後、Apple標準の評価画面からすぐにフィードバックできます
• 設定にApp Storeの評価・レビュー画面へのリンクを追加しました
• 利用日数の判定は端末内だけに保存され、セッションやプロジェクト情報を収集・送信しません
• 安定性の改善

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (v1.0.6, iOS — 提出文言)

```
フィードバック導線と安定性を改善しました。

• 十分に利用した後、Apple標準の評価画面からすぐにフィードバックできます
• 設定にApp Storeの評価・レビュー画面へのリンクを追加しました
• 利用日数の判定は端末内だけに保存され、セッションやプロジェクト情報を収集・送信しません
• 安定性の改善

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (v1.0.5, macOS — 提出文言)

```
ペアリングとダッシュボードの信頼性を改善しました。

• ダッシュボードサービスが再起動・切り替えされても、1台のMacで一貫したペアリングIDを維持
• ペアリング済みのiPhone・iPad・ハードウェアダッシュボードが認証を失わず再接続
• ローカルネットワーク検出でペアリング認証情報を公開しない設計を維持
• 未ペアリング機器の認証エラー表示を改善
• 安定性の改善

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (v1.0.5, iOS — 提出文言)

```
接続とペアリングの信頼性を改善しました。

• Macでペアリングが必要な場合、一般的な接続エラーではなく「Unauthorized」と対処方法を明確に表示
• ペアリング済みのMacはダッシュボードサービスの再起動・切り替え後もペアリングを維持
• ローカルネットワーク検出でペアリング認証情報を公開しない設計を維持
• 安定性の改善

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (v1.0.4, macOS — セキュリティ強化, #145)

```
ローカルネットワークのセキュリティ強化。

• ペアリングトークンがネットワーク上から取得できなくなりました — デバイス接続は QR ペアリングで行います
• 未ペアリングのネットワーク接続はすべて拒否されます(この Mac 上のアプリには影響ありません)
• ペアリング済みのデバイスは再接続やネットワーク変更後もペアリングを維持します
• 再起動後にデーモンがポートを取り戻せない問題を修正
• 安定性の改善

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (v1.0.4, iOS — ペアリング変更対応)

```
接続とペアリングの改善。

• セキュリティ強化: Mac への接続に QR ペアリングを使用します(Mac の自動検出はこれまで通りです)
• 一度ペアリングすれば維持されます — 再接続のたびにスキャンし直す必要はありません
• 安定性の改善

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (v1.0.2, macOS — メンテナンス)

```
安定性の改善アップデート。

• ダッシュボードが起動時に内蔵デーモンへ確実に接続されるようになりました
• ライブセッション画面のまれなクラッシュを修正
• テキストデコードの不具合で空白になることがあったCodex使用量ゲージを復元
• 監視中のCodex・OpenCode・Antigravityセッションがタイムラインから消える問題を修正

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (v1.0.2, iOS — 審査対応ビルド)

```
接続画面の安定性を改善しました。

• Macの検索完了後も読み込み表示が続く問題を修正
• Macが見つからない場合に、明確な完了状態と再検索ボタンを表示
• Macなしでも確認できる内蔵Device Previewを追加

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (v1.0.1, macOS — メンテナンス)

```
安定性の改善アップデート — 初回リリース後の信頼性修正です。

• ダッシュボードが内蔵デーモンに時々つながらない問題を修正
• セッション画面のまれなクラッシュを修正
• 接続中のすべてのサーフェスで画面スリープの挙動を統一
• Codex使用量ゲージを復元（テキストデコードの不具合で空白になることがありました）
• 接続中のESP32シリアルポートが停止した際の復旧を強化

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (v1.0.1, iOS — 1.0.0審査通過後に配信)

```
安定性の改善アップデート。

• ペアリング中のMacの画面が点いている間、iPad・iPhoneの画面も消えず、ライブ状態が見え続けます

フィードバックはいつでも歓迎します: admin@foundby.kr
```

### What's New (for v1.0.0, 4000字)

**macOS App**

```
🎉 AgentDeck、初のApp Storeリリース — エージェントを、静かな1画面に。

主な機能:
• Mac + iPad 同時ペアリング（Bonjour自動検出 + QRフォールバック）
• Claude Code + オプトインのCodex/OpenClawセッションのリアルタイムモニタリング
• APMEエージェントパフォーマンス評価（Apple Intelligenceオンデバイス）
• Swiftアプリ内蔵の17種デバイスプレビューギャラリー
• OpenClaw Gatewayネイティブ連携（自己生成Ed25519 identity + Keychain）
• 音声入力（Apple SFSpeechオンデバイス、追加インストール不要）
• ESP32 Wi-Fiプロビジョニング & Pixooマトリックス管理インアプリシート
• 初回起動時3ペインオンボーディング

フィードバック歓迎: admin@foundby.kr
```

**iOS App**

```
🎉 AgentDeck iOSコンパニオン、初のApp Storeリリース

主な機能:
• Mac・iPad/iPhone 同時ペアリング（Bonjour自動検出 + QRフォールバック）
• Claude Code + オプトインのCodex/OpenClawセッションのリアルタイムモニタリング（Macからリレー）
• Macで計算されたAPME評価スコアの閲覧
• OpenClaw Gatewayステータスの読み取り専用ミラーリング
• ESP32/Pixoo/Timebox/D200Hハードウェアステータスの読み取り専用ミラーリング

同一Wi-Fi上のMacでAgentDeckが実行中である必要があります。

フィードバック歓迎: admin@foundby.kr
```

---

## 🇺🇸 English (Primary)

### App Name (30 chars)

```
AgentDeck Dashboard
```

### Subtitle (30 chars)

```
Every agent, one calm surface
```

### Promotional Text (170 chars, editable without review)

**macOS App**

```
Follow your AI coding sessions, requests, responses and CI waits at a glance.
```

**iOS App**

```
Follow your AI coding sessions, requests, responses and CI waits from your paired Mac at a glance.
```

### Description (4000 chars)

**macOS App**

```
AgentDeck Dashboard pulls your coding agents — Claude Code, Codex, OpenCode, and OpenClaw — out of the terminal and onto one calm screen. Its sandboxed, built-in Swift daemon handles session tracking, hook events, and local pairing.

"Stop Chatting. Start Steering."

You steer in your own terminal — AgentDeck keeps watch. Run sessions in parallel and still see who's working and who's waiting on you: progress, tool calls, token usage, and scores in one place. Come back only when the amber light asks.

— Highlights —

• Live session monitoring
Claude Code hooks, opt-in Codex lifecycle hooks, OpenCode local-server events, and OpenClaw Gateway events render as terrarium creatures. Each session swims, processes, or awaits input so status is clear at a glance.

• Free iPad/iPhone companion
Auto-discovers your Mac over Wi-Fi via Bonjour. QR pairing is available on reachable networks. Keep your agents in view from a second screen without alt-tabbing.

• APME agent performance evaluation
Finished turns are scored against category-specific rubrics. The default Apple Intelligence Foundation Models backend is on-device, free, and uses no network. Opt-in remote backends you point at yourself — Anthropic API, any OpenAI-compatible server, or a local MLX server — are alternatives; only then does the evaluated turn content leave your Mac, to the endpoint you chose.

• Device preview gallery
Preview the app's built-in layouts for Stream Deck+, e-ink readers, ESP32 panels, LED matrices, iPad, and TUI — no hardware needed. See every supported surface, previewed live: https://puritysb.github.io/AgentDeck/

• OpenClaw Gateway native integration
Auto-pairs as an operator client when an OpenClaw Gateway is running locally (ws://127.0.0.1:18789). Self-generated Ed25519 identity stored in Keychain; the Gateway-issued device token is reused on reconnect.

• Opt-in Claude Code hooks
AgentDeck never auto-installs hooks. Enable them in Settings and explicitly select ~/.claude/settings.json. Remove them any time.

• Voice input with zero install
Press the voice button, speak your command, and Apple's on-device SFSpeechRecognizer transcribes locally — no whisper.cpp, no sox, no model download. Audio never leaves your device.

— Optional hardware integrations —

• Ulanzi D200H Deck Dock (Ulanzi Studio plugin)
• Divoom Pixoo LED matrix (Wi-Fi)
• Divoom Timebox Mini / iDotMatrix (Bluetooth LE)
• Supported ESP32 status displays (USB serial monitoring and Wi-Fi provisioning)
• Elgato Stream Deck+ (requires Elgato software + AgentDeck plugin)

None of the hardware is required — everything above runs on a stock Mac.

— Privacy and security —

• Core operation and evaluation data stay on your device. Only integrations you explicitly enable contact their configured local service or API.
• Voice recordings are transcribed on-device; the audio never leaves your Mac/iPad.
• Fully App Sandbox compliant (Apple Review Guideline 2.5.2).
• The local WebSocket (port 9120) accepts connections only from this Mac and your paired iOS companion on the same Wi-Fi. No external exposure.
• Claude Code hook installation requires explicit NSOpenPanel consent + a security-scoped bookmark.

— System requirements —

• macOS 26 or later
• iOS 17 / iPadOS 17 or later
• Apple Silicon or Intel Mac (a supported Apple Silicon Mac is required for on-device Foundation Models scoring)

AgentDeck needs no separate AgentDeck executable. Device Preview, iPad pairing, voice input, APME reports, and optional hardware status output are provided by the app. Enable Claude Code/Codex hooks or OpenCode/OpenClaw integration when you want existing sessions to appear.

— Independence and trademarks —

AgentDeck is independent and is not affiliated with or endorsed by Anthropic, OpenAI, Google, SST, Corsair/Elgato, DIVOOM, Ulanzi, Waveshare, or any other third party mentioned. All trademarks belong to their owners. Full notices: https://github.com/puritysb/AgentDeck/blob/master/ATTRIBUTION.md
```

**iOS App**

```
AgentDeck for iOS is a companion that pairs with AgentDeck running on your Mac and mirrors your running sessions live. Live sessions require a Mac on the same Wi-Fi, while the built-in Device Preview remains available without a Mac.

"Stop Chatting. Start Steering."

While Claude Code or another AI agent runs on your Mac, see session progress, tool calls, token usage, and evaluation scores live on your iPad or iPhone. Step away from the desk without missing the moment you're needed.

— Highlights —

• Live session monitoring
Your Mac's Claude Code hooks, opt-in Codex lifecycle hooks, OpenCode local-server events, and OpenClaw Gateway events render as terrarium creatures. Each session swims, processes, or awaits input so status is clear at a glance.

• Mac pairing (free)
Auto-discovers your Mac over Wi-Fi via Bonjour. QR pairing is available on reachable networks. Keep your agents visible from a second screen without alt-tabbing.

• APME score viewing
See agent-turn evaluation scores, scored against category-specific rubrics on your Mac. Scoring itself runs on the Mac; the iOS app only displays the results.

• OpenClaw Gateway status mirror
View the session list, model catalog, and tool approval requests of an OpenClaw Gateway paired to your Mac, read-only.

• Hardware status mirror
View the status of hardware connected to your Mac — Ulanzi D200H, supported ESP32 boards, Divoom Pixoo/Timebox Mini, iDotMatrix — read-only. Without a Mac, the built-in Device Preview still lets you change the device, agent, state, and session count locally. Voice input, Claude Code hook installation, and direct hardware control are Mac-app-only features.

— Privacy and security —

• The app itself collects no data and only talks to your paired Mac on the same Wi-Fi network.
• Fully App Sandbox compliant (Apple Review Guideline 2.5.2).
• Local network access is used only to discover and pair with your Mac; no external server is contacted.

— System requirements —

• iOS 17 / iPadOS 17 or later
• A Mac on the same Wi-Fi network running AgentDeck

— Independence and trademarks —

AgentDeck is independent and is not affiliated with or endorsed by Anthropic, OpenAI, Google, SST, Corsair/Elgato, DIVOOM, Ulanzi, Waveshare, or any other third party mentioned. All trademarks belong to their owners. Full notices: https://github.com/puritysb/AgentDeck/blob/master/ATTRIBUTION.md
```

### Keywords (100 chars)

```
claude code,ai,agent,dashboard,monitoring,apme,openclaw,codex,ipad,stream deck,developer
```

### What's New (v1.9.1)

**macOS App**

```
• Refined initial setup and connection recovery.
• Improved background-task counts and status on device displays.
• Preserved partially known evaluation costs at startup and avoided unnecessary recalculation.
• Fixed creature timeline filters and separated each screen’s history selection from the device control target.
```

**iOS App**

```
• Improved recovery during initial setup, Mac selection and QR pairing.
• Refined consistency of background-task displays.
• Fixed creature timeline filters and separated each screen’s history selection from the device control target.
```

### What's New (v1.9.0)

**macOS App**

```
• A new first-use flow lets you choose your aquarium appearance and set up only the agent integrations you want. Skip any step or reopen setup later.
• Small companions orbit your agent creatures to show background tasks and their completion.
• Improved session identity, timeline deduplication, reconnection and pairing recovery.
• Refined scenes and expressions for optional pixel displays.
```

**iOS App**

```
• Choose your aquarium appearance in a new first-use flow, then connect through Mac discovery, approval or QR pairing. Offline previews remain available.
• Background tasks received from your paired Mac appear as small companions orbiting their agent.
• Improved reconnection, session identity and duplicate timeline handling.
```

### What's New (v1.7.0)

**macOS App**

```
• Adds a new mermaid character for Hermes sessions in the aquarium and device previews. Connected Hermes sessions are read-only.
• Improves Codex, OpenCode and Kiro observation and reconnect handling. Codex configuration preserves existing user settings more safely.
• Shows purchased Codex credits when a plan window is exhausted.
• Groups each OpenClaw run's tool activity into one timeline entry.
• Improves Wi-Fi updates for USB-connected ESP32 displays and pixel-display rendering.
```

**iOS App**

```
• Displays Hermes sessions received from your paired Mac with a new mermaid character.
• Shows purchased Codex credit balances and the consolidated OpenClaw timeline.
• Improves session-state presentation and device previews.
```

### What's New (v1.4.0)

**macOS App**

```
• Adds optional z.ai GLM Coding Plan usage, with separate credit and MCP tool-call readings.
• Improves Codex observation setup with clear error explanations, retry, and file re-selection. Existing enabled hooks are preserved; incompatible settings are explained instead of silently stopping.
• Keeps account usage current and clears old z.ai readings when a key changes, without restarting the dashboard service.
• Improves session ordering, device coordination, and live previews with more complete usage labels and layouts.
```

**iOS App**

```
• Shows z.ai GLM Coding Plan usage received from your paired Mac, with distinct credit and MCP tool-call readings.
• Improves live device previews, including provider marks, usage labels, crowded deck layouts, and round-screen placement.
• Displays updated usage and session ordering from the paired Mac more consistently.
```

### What's New (v1.2.0, macOS — review-corrected copy)

```
• Pair a Device: devices that cannot scan a QR code now appear in the Pair a Device window when they try to connect, and you approve or dismiss each one. Approval is scoped to that specific device, and the default with no action remains refusal.
• Desktop Codex sessions now wear their own badge on the built-in daemon, matching the rest of AgentDeck.
• Each Mac now advertises a consistent network identity, so several Macs coexist cleanly on one network.
• Fixed: paired mobile companions now keep the session roster visible when a daemon sends fractional timestamps.
```

### What's New (v1.1.0, macOS — submission copy)

```
The Mac app's standalone daemon is substantially more capable.

• Low-power readers can sync Feed and replay offline choices without Node.js
• Interrupted firmware downloads resume, and an update clears only after the installed version is confirmed
• Every Surface connection negotiates and enforces its allowed event and command scope
• All staged update data stays inside the Mac app's container

Existing dashboards and pairing flows remain compatible.
```

### What's New (v1.0.6, macOS — submission copy)

```
Feedback-flow and stability improvements.

• After meaningful use, share feedback directly through Apple's native rating prompt
• Added an App Store rating and review link in Settings
• Usage-day eligibility stays on device; no session or project information is collected or sent
• Stability improvements

Thanks for the feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.6, iOS — submission copy)

```
Feedback-flow and stability improvements.

• After meaningful use, share feedback directly through Apple's native rating prompt
• Added an App Store rating and review link in Settings
• Usage-day eligibility stays on device; no session or project information is collected or sent
• Stability improvements

Thanks for the feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.5, macOS — submitted copy)

```
Pairing and dashboard reliability update.

• One Mac now keeps a consistent pairing identity when its dashboard service restarts or hands over
• Paired iPhone, iPad, and hardware dashboards reconnect without losing authorization
• Local-network discovery never exposes pairing credentials
• Unpaired clients receive clearer authorization diagnostics
• Stability improvements

Thanks for the feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.5, iOS — submitted copy)

```
Connection and pairing reliability update.

• Clear “Unauthorized” guidance replaces generic connection errors when a Mac requires pairing
• A paired Mac now stays paired when its dashboard service restarts or hands over
• Local-network discovery never exposes pairing credentials
• Stability improvements

Thanks for the feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.4, macOS — security hardening, #145)

Submitted 2026-08-07. Delta is 1.0.3 → 1.0.4: the LAN default-deny fix (GitHub
issue #145) plus the daemon port-reclaim fix. App-Store-app items only.

```
Local-network security hardening.

• The pairing token is no longer discoverable on your network — devices now pair via QR code
• Unpaired network connections are rejected (apps on this Mac are unaffected)
• Paired devices now stay paired across reconnects and network changes
• Fixed the daemon failing to reclaim its port after a restart
• Stability improvements

Thanks for the feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.4, iOS — pairing change rider)

```
Connection and pairing update.

• Security hardening: connecting to your Mac now uses QR pairing (discovery still finds your Mac automatically)
• Once paired, your Mac stays paired — reconnecting no longer asks you to scan again
• Stability improvements

Thanks for the feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.2, macOS — maintenance)

macOS ships 1.0.2 as a reliability update on build 3901 (the `apple-v1.0.2` CI
upload; build number is CI-owned — never set it by hand). Because 1.0.1 never
shipped publicly and 1.0.0 is live, this What's New folds the 1.0.1 and 1.0.2
fixes together (only the ones that ship in the App Store Swift app — CLI-daemon-only
items like ESP32 serial recovery are excluded). Submitted for review 2026-07-24.

```
Reliability update.

• The dashboard now reliably connects to its built-in daemon on launch
• Fixed a rare crash in the live session view
• Restored the Codex usage gauge that a text-decoding bug could leave blank
• Observed Codex, OpenCode, and Antigravity sessions no longer drop off the timeline

Thanks for the feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.2, iOS — review response build)

```
Connection-screen reliability update.

• Fixed the loading indicator continuing after Mac discovery completed
• Added a clear no-Mac state with a Search Again action
• Added a built-in Device Preview that works without a paired Mac

Thanks for the feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.1, macOS — maintenance)

Only the macOS app ships 1.0.1 now; the iPhone/iPad companion carries its fix on a
later train while 1.0.0 finishes review. Build 3702.

```
Maintenance update — reliability fixes for the first release.

• Fixed the dashboard sometimes failing to connect to its own built-in daemon
• Fixed a rare crash in the live session view
• Display-sleep now behaves consistently across every connected surface
• Restored the Codex usage gauge (a text-decoding bug could blank it)
• More resilient recovery when a connected ESP32's serial port stalls

Thanks for the early feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.1, iOS — ships after 1.0.0 review clears)

```
Reliability update.

• The screen now stays awake while your paired Mac's display is on, so live status stays visible

Thanks for the early feedback — keep it coming: admin@foundby.kr
```

### What's New (v1.0.0, 4000 chars)

**macOS App**

```
🎉 AgentDeck Dashboard — first App Store release. Every agent on one calm screen.

What's in v1.0.0:
• Mac + iPad simultaneous pairing (Bonjour auto + QR fallback)
• Real-time Claude Code + opt-in Codex/OpenClaw session monitoring
• APME agent performance scoring (Apple Intelligence on-device)
• Built-in Swift Device Preview gallery of 17 display targets
• OpenClaw Gateway native pairing (self-generated Ed25519 in Keychain)
• Voice input via Apple SFSpeech — no install, fully on-device
• ESP32 Wi-Fi provisioning & Pixoo matrix in-app sheets
• 3-pane first-launch onboarding

Feedback welcome: admin@foundby.kr
```

**iOS App**

```
🎉 AgentDeck — first App Store release (iOS companion)

What's in v1.0.0:
• Mac + iPad/iPhone simultaneous pairing (Bonjour auto + QR fallback)
• Real-time Claude Code + opt-in Codex/OpenClaw session monitoring (relayed from your Mac)
• View APME scores computed on your Mac
• Read-only OpenClaw Gateway status mirror
• Read-only ESP32/Pixoo/Timebox/D200H hardware status mirror

Requires AgentDeck running on a Mac on the same Wi-Fi network.

Feedback welcome: admin@foundby.kr
```

---

## Screenshot Guidance

The upload-ready set is in `apple/appstore-submission/screenshots/`. Do not upload the older raw captures in `apple/appstore-screenshots/`; several are duplicate onboarding frames or non-App-Store desktop captures.

Current upload-ready set per locale: 5 macOS + 4 iPhone + 4 iPad screenshots (English, Korean, Japanese). The mobile dashboards use deterministic sample sessions and contain no real project names, auth tokens, local IP addresses, or USB paths.

### macOS upload order (2880×1800)

1. **Device Preview** — hardware-optional value proposition with Stream Deck+ selected.
2. **Agent evaluation (APME)** — Foundation Models selected and Apple Intelligence ready.
3. **Integrations** — opt-in Claude/Codex observation and local account status handled by the Swift app.

### iPhone upload order (1284×2778, 6.5-inch)

1. **Welcome** — product value proposition.
2. **Live dashboard** — three privacy-safe sample agents in processing and idle states.
3. **Attention** — a focused permission request from the Swift-daemon dashboard.

### iPad upload order (2064×2752, 13-inch)

1. **Live dashboard** — full session list, topology, aquarium, and timeline.
2. **Attention** — permission state with the selected agent surfaced prominently.
3. **Aquarium view** — HUD-reduced view of the three agent creatures and timeline.

---

## App Privacy (ASC form)

Data collection answers for the App Privacy questionnaire:

| Question | Answer |
|---|---|
| Does your app collect data? | **Yes** — only when the user enables an optional remote evaluation backend and points it at an endpoint they choose |
| Data types collected | Other User Content; Product Interaction |
| Linked to the user | Yes (the user supplies the API credential for the endpoint they configured) |
| Purpose | App Functionality |
| Data used for tracking | None |
| Advertising/marketing use | None |

Backed by:
- No analytics SDKs (no Firebase, no Amplitude, no Segment).
- No crash reporting beyond macOS/iOS system-level (users opt into via Apple, not via us).
- APME scores are stored locally. The default Foundation Models backend is on-device and contacts no network endpoint.
- Remote evaluation backends are opt-in and the user types in the endpoint. When one is selected, the agent turn content required for evaluation and the associated API interaction data are sent to that endpoint for app functionality, and may be linked through the credential the user supplied:
  - **Anthropic API** — turn content goes to Anthropic.
  - **OpenAI-compatible** — turn content goes to whatever OpenAI-compatible server the user configures. This may be a loopback server on their own machine (Ollama, LM Studio, vLLM, llama.cpp), in which case nothing leaves the device, or a remote third-party endpoint such as OpenRouter used with the user's own key, in which case turn content is transmitted to that third party.
  - **MLX local server** — loopback HTTP to a server the user started; nothing leaves the device.
- AgentDeck sends evaluation data to no endpoint of its own; there is no AgentDeck-operated server.
- Voice audio processed on-device.

---

## App Review Notes

Condense `apple/APP_REVIEW_NOTES.md` into the App Store Connect "Review Notes" field — the field caps at 4,000 characters and the full file is ~23,000, so paste the relevant sections, not the whole file. Key points the reviewer will care about:

1. Why we run a local WebSocket server (iPad companion).
2. OpenClaw Gateway-native pairing (self-generated identity, not file read).
3. Zero bundled subprocess — verified by `apple/scripts/verify-appstore-archive.sh` in CI.
4. Claude Code hooks are opt-in via NSOpenPanel.
5. Voice uses Apple on-device SFSpeech (no network, no whisper).

No demo account required — the app doesn't have user accounts.

**macOS review**: reviewer can open "Preview Devices" to see the Swift app's 17 built-in layouts without a real session, then enable only the agent integrations they want to test.

**iOS/iPadOS review**: with no Mac present, discovery settles into a bounded no-Mac state. Tap **Explore without a Mac** to open the built-in synthetic Device Preview; its device, agent, state and session-count controls work offline in the release build. For live sessions, pair with AgentDeck on a Mac on the same network using Bonjour or the in-app QR flow. Reviewers can assess the preview without any agent or hardware installation.

---

## Copyright / Support URL

| Field | Value |
|---|---|
| Copyright | `© 2026 Serendipity Bound` |
| Support URL | `https://github.com/puritysb/AgentDeck/issues` |
| Marketing URL | `https://puritysb.github.io/AgentDeck/` |
| Privacy Policy URL | `https://puritysb.github.io/AgentDeck/#privacy` |

Marketing URL은 GitHub Pages 랜딩(2026-07-19 제출 시 실제 입력값). 레포 자체는 Support URL로만 노출한다.

The public policy must disclose every opt-in remote evaluation backend that can carry turn content off the device — Anthropic API and any user-configured OpenAI-compatible endpoint, including remote third parties such as OpenRouter — as well as microphone, speech recognition, local network, user-selected files, USB/Bluetooth hardware access, credentials, and the contact email. When a backend is added to the app, update the policy in `scripts/pages-index.html` in the same commit.
