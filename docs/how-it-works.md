# How Rep works

From the whole system down to single functions. Read top to bottom, or jump to a level.

1. [The system](#1-the-system)
2. [Files and who calls whom](#2-files-and-who-calls-whom)
3. [One round, end to end](#3-one-round-end-to-end)
4. [Screens and navigation](#4-screens-and-navigation)
5. [content.ts: building a conversation](#5-contentts-building-a-conversation)
6. [db.ts: progress](#6-dbts-progress)
7. [gemini.ts: the live conversation](#7-geminits-the-live-conversation)
8. [gemini.ts: hints and feedback](#8-geminits-hints-and-feedback)
9. [App.tsx: each screen](#9-apptsx-each-screen)
10. [Build, config and checks](#10-build-config-and-checks)

## 1. The system

Rep is a phone app with no server of its own. It talks to two Gemini models and keeps progress in a database on the device.

```mermaid
flowchart LR
    User([Learner])
    subgraph Phone
        App[Rep app<br/>Expo / React Native]
        Mic[/Microphone/]
        Spk[/Speaker/]
        DB[(rep.db<br/>SQLite)]
    end
    subgraph Google
        Live[gemini-3.8-live<br/>spoken partner]
        Text[gemini-3.5-flash-lite<br/>hints and feedback]
    end

    User -- taps, typing --> App
    User -- voice --> Mic --> App
    App -- character voice --> Spk --> User
    App <-- "WebSocket: audio and transcripts" --> Live
    App <-- "HTTPS: prompt in, JSON out" --> Text
    App <-- "one row per finished round" --> DB
```

`voice-test/index.html` is not part of the app. It is a standalone browser page that tries the same Live API: you paste a key, talk, and see transcripts and reply delay.

## 2. Files and who calls whom

```mermaid
flowchart TD
    index[index.ts<br/>registers App] --> app[App.tsx<br/>screens and navigation]
    app -- "chapters, events, makeBrief, pathStates" --> content[content.ts<br/>content and pure logic]
    app -- "loadProgress, saveRound" --> db[db.ts<br/>storage]
    app -- "useConversation, getHint, getFeedback, hasKey" --> gem[gemini.ts<br/>everything Gemini]
    check[check.ts<br/>assertions, run by node] --> content
    db --> sqlite[expo-sqlite]
    gem --> audio[react-native-audio-api]
    gem --> net[fetch and WebSocket]
```

| File | Job | Depends on React Native? |
|---|---|---|
| `rep/index.ts` | Hands `App` to Expo | yes |
| `rep/App.tsx` | All UI and the router | yes |
| `rep/content.ts` | Skills, events, characters, unlock rules, prompt building | no, so `check.ts` can run it in plain Node |
| `rep/db.ts` | The only place that touches SQLite | yes |
| `rep/gemini.ts` | The only place that touches the network or audio | yes |

`content.ts`, `db.ts` and `gemini.ts` never import each other. `App.tsx` is the only thing that joins them.

## 3. One round, end to end

```mermaid
sequenceDiagram
    actor U as Learner
    participant A as App.tsx
    participant C as content.ts
    participant G as gemini.ts
    participant L as Gemini Live
    participant T as Flash Lite
    participant D as db.ts

    U->>A: Open the app
    A->>D: loadProgress()
    D-->>A: met and total per ref
    A->>C: pathStates(skills, met)
    C-->>A: mastered / current / locked
    U->>A: Continue (or Start rehearsal)
    A->>C: makeBrief(source, met)
    C-->>A: Brief (scene, goal, partner, systemPrompt)
    U->>A: Start talking
    A->>G: useConversation(systemPrompt)
    G->>L: setup with systemPrompt
    L-->>G: setupComplete
    loop each turn
        U->>G: speech
        G->>L: 16 kHz PCM chunks
        L-->>G: both transcripts, 24 kHz reply audio
        G-->>U: plays the reply, mic held back
    end
    opt Stuck?
        A->>G: getHint(goal, partner, transcript)
        G->>T: prompt
        T-->>A: line, why
    end
    U->>A: End conversation (or 5:00)
    A->>G: stop(), transcript()
    A->>G: getFeedback(goal, partner, lines)
    G->>T: prompt with transcript
    T-->>A: goalMet, worked, tryNext
    A->>D: saveRound(ref, goalMet)
```

## 4. Screens and navigation

`App` holds one value, `screen`, and renders the matching component. There is no navigation library. `go(next)` sets the screen and bumps a `visit` counter used as the React `key`, so every navigation mounts a fresh screen that re-reads progress.

```mermaid
stateDiagram-v2
    [*] --> home
    home --> path: Path
    home --> events: Events
    path --> home: back
    events --> home: back
    events --> event: pick an event
    event --> events: back
    path --> brief: Continue / Practice again
    event --> brief: Start rehearsal
    brief --> path: back (skill)
    brief --> event: back (moment)
    brief --> talk: Start talking
    talk --> feedback: End, or 5 minutes
    feedback --> brief: New round
    feedback --> path: Done (skill)
    feedback --> event: Done (moment)
```

What travels with each screen:

| Screen | Carries | Component |
|---|---|---|
| `home` | nothing | `Landing` |
| `path` | nothing | `PathMap` |
| `events` | nothing | `EventsList` |
| `event` | `event: EventDef` | `EventDetail` |
| `brief` | `brief: Brief` | `BriefScreen` |
| `talk` | `brief: Brief` | `Talk` |
| `feedback` | `brief: Brief`, `lines: Line[]` | `FeedbackScreen` |

## 5. content.ts: building a conversation

### The data

```mermaid
flowchart LR
    Chapter -->|skills| Skill["Skill<br/>id, name, explain, example,<br/>goal, nudge?"]
    EventDef["EventDef<br/>id, name, blurb, icon, partner"] -->|moments| Moment["Moment<br/>id, name, tip, goal, scene,<br/>skillId?, nudge?"]
    Skill --> Source{{"Source<br/>kind: skill or moment"}}
    Moment --> Source
    EventDef --> Source
    Style[PartnerStyle<br/>easy / reserved / hard] --> Source
    Source --> Brief["Brief<br/>source, ref, title, scene,<br/>goal, partnerName, systemPrompt"]
```

Shipped content: 1 chapter with 6 skills, 2 events with 9 moments, 8 characters, 6 everyday scenes, 3 partner styles. `skillId` links a moment to a skill but the app never reads it; only `check.ts` does.

### pathStates: which skills are open

In: the skill list and `met` (successful rounds per skill id). Out: one state per skill. A skill is mastered at `MASTERY_ROUNDS = 3`.

```mermaid
flowchart TD
    Start([open = true]) --> Next[next skill]
    Next --> M{met >= 3?}
    M -- yes --> Ma[mastered]
    M -- no --> O{open?}
    O -- yes --> Cu[current, then open = false]
    O -- no --> Lo[locked]
```

So there is at most one `current` skill, and a later skill that is already mastered does not unlock the gap before it.

### styleForRounds: how hard the partner is (Path only)

```mermaid
flowchart LR
    met[met rounds] --> a{"floor(met / 3), max 2"}
    a -- "0 (0-2 rounds)" --> easy
    a -- "1 (3-5)" --> reserved
    a -- "2 (6 or more)" --> hard
```

Events ignore this: you pick the style yourself.

### makeBrief: one conversation

In: `source`, `met`, and `rand` (injectable so tests are repeatable). Out: a `Brief`. No side effects.

```mermaid
flowchart TD
    src[source] --> kind{kind?}
    kind -- skill --> s1["style = styleForRounds(met)<br/>scene = random everyday scene<br/>role = a stranger talks to you"]
    kind -- moment --> s2["style = the one you picked<br/>scene = the moment's scene<br/>role = the event's partner"]
    rand[rand] --> person[random character]
    s1 --> prompt
    s2 --> prompt
    person --> prompt
    prompt["systemPrompt, joined lines:<br/>1 who you are<br/>2 setting and role<br/>3 stay in character, never coach<br/>4 let them speak first, keep it short<br/>5 partner style<br/>6 drop small details<br/>7 item.nudge if any"] --> out["Brief<br/>ref = skill or moment id"]
```

`ref` is the progress key, so ids must be unique across skills and moments. `check.ts` asserts that.

## 6. db.ts: progress

One table, `rounds(id, ref, goal_met, created_at)`, created when the module is first imported. Calls are synchronous.

```mermaid
flowchart LR
    fb[FeedbackScreen] -- "saveRound(ref, goalMet)" --> ins[INSERT one row] --> T[(rounds)]
    T --> q["SELECT ref, SUM(goal_met), COUNT(*)<br/>GROUP BY ref"] -- "loadProgress()" --> P["Progress<br/>met: ref to successes<br/>total: ref to attempts"]
    P --> Landing
    P --> PathMap
    P --> EventDetail
    P --> again[FeedbackScreen: New round]
```

`met` drives stars, unlocking and difficulty. `total` only drives "Rehearsed N times" and which moment is preselected.

## 7. gemini.ts: the live conversation

`useConversation(systemPrompt)` is a React hook that owns one spoken conversation. It connects when `Talk` mounts and cleans up when it unmounts.

| In | Out |
|---|---|
| `systemPrompt` | `phase`, `error`, `lines`, `muted` (state) |
| | `toggleMute()`, `setPaused(bool)`, `sendText(text)`, `stop()`, `transcript()` |

Long-lived objects (socket, recorder, audio context, playback queue, flags) live in a ref, so callbacks always see current values.

### Phase

```mermaid
stateDiagram-v2
    [*] --> connecting
    connecting --> listening: setupComplete
    listening --> speaking: reply audio arrives
    speaking --> listening: playback ends + 300 ms
    speaking --> listening: interrupted
    connecting --> ended: no permission, error, socket closed, stop
    listening --> ended: stop or socket closed
    speaking --> ended: stop or socket closed
    ended --> [*]
```

### start(): connecting

```mermaid
flowchart TD
    A[requestRecordingPermissions] --> B{granted?}
    B -- no --> E[set error, stop]
    B -- yes --> S{already stopped?}
    S -- yes --> X([return])
    S -- no --> C[configure and activate the audio session]
    C --> D{stopped meanwhile?}
    D -- yes --> X([return])
    D -- no --> F[24 kHz AudioContext and playback queue]
    F --> G[open WebSocket with the key]
    G --> H["onopen: send setup<br/>model, AUDIO replies, systemPrompt,<br/>transcribe both sides"]
    H --> I[setupComplete: phase = listening, startMic]
```

### startMic(): what gets sent

16 kHz mono, 1600 samples per buffer (100 ms).

```mermaid
flowchart TD
    chunk[mic buffer] --> a{socket open?}
    a -- no --> drop([drop])
    a -- yes --> b{muted or paused?}
    b -- yes --> drop
    b -- no --> c{"now < speakingUntil + 300 ms?"}
    c -- "yes (partner still audible)" --> drop
    c -- no --> d[b64FromFloat32<br/>float to 16-bit PCM to base64] --> send[send realtimeInput.audio]
```

The hold-back is the echo cancellation. The cost: you cannot interrupt the partner by voice. `EXPO_PUBLIC_ECHO_CANCEL=1` turns on the platform's voice processing, but it is untested on a phone.

### onmessage: what comes back

```mermaid
flowchart TD
    msg[server message] --> p[parse JSON]
    p --> s{setupComplete?}
    s -- yes --> l[phase = listening, startMic]
    p --> sc{serverContent?}
    sc -- interrupted --> i[clear queued audio, phase = listening]
    sc -- inputTranscription --> y["push('you', text)"]
    sc -- outputTranscription --> t["push('them', text)"]
    sc -- audio part --> au["float32FromB64, enqueue<br/>speakingUntil += duration<br/>phase = speaking, reset timer"]
```

`push` appends to the last line if the same person is still talking, otherwise starts a new line. The result is the `Line[]` transcript used by captions, hints and feedback.

### stop(): teardown

Safe to call twice. Clears the timer, closes the socket, stops the recorder and queue, closes the audio context, deactivates the audio session, sets `ended`. It is reached from: End or the time limit, unmount, permission denial, a start error, and the socket closing.

## 8. gemini.ts: hints and feedback

Both are one HTTPS call to Flash Lite, asking for JSON, with the fields checked before use.

```mermaid
flowchart LR
    gh["getHint(goal, partner, lines)"] --> gj
    gf["getFeedback(goal, partner, lines)"] --> gj
    sc["script(lines)<br/>Learner: ... / Dana: ..."] --> gh
    sc --> gf
    gj["generateJson(prompt)<br/>POST generateContent"] --> v{"HTTP ok and<br/>JSON object?"}
    v -- no --> err[throw]
    v -- yes --> f{required fields<br/>present?}
    f -- no --> err
    f -- yes --> out["Hint: line, why<br/>Feedback: goalMet, worked, tryNext"]
```

`hasKey` is true when `EXPO_PUBLIC_GEMINI_KEY` is set. Without it the practice buttons are disabled. The key is compiled into the app, which is fine for personal use only.

## 9. App.tsx: each screen

### Shared pieces

| Piece | In | Gives |
|---|---|---|
| `Button` | label, onPress, quiet, disabled | full-width button |
| `IconButton` | label, icon, active, onPress | round toggle with caption |
| `Card` | children, outlined | boxed content |
| `Page` | children, actions, back | scrolling body, actions pinned at the bottom, keyboard avoidance |

### Landing

```mermaid
flowchart LR
    lp[loadProgress] --> ps[pathStates] --> v["next skill name<br/>mastered count and bar"]
    v --> P[Path card] -- tap --> path([path])
    E[Events card] -- tap --> ev([events])
    hk{hasKey?} -- no --> warn[missing key message]
```

### PathMap

```mermaid
flowchart TD
    lp[loadProgress] --> ps[pathStates]
    layout[onLayout: width, height] --> at["at(p): point on the road<br/>x swings with cos, y climbs"]
    at --> road[240 overlapping dots,<br/>colored up to your position]
    at --> nodes[skill stops with 0-3 stars]
    ps --> nodes
    nodes -- "tap unlocked stop" --> picked[picked skill]
    picked --> card[card: round N of 3, or mastered]
    card -- Continue --> mb["makeBrief(skill, met)"] --> brief([brief])
```

The map is plain views, not SVG, to avoid another native build.

### EventsList and EventDetail

```mermaid
flowchart LR
    events[events from content.ts] --> list[EventsList] -- tap --> d[EventDetail]
    lp["loadProgress().total"] --> d
    d --> st[style: easy by default]
    d --> mo[moment: first never rehearsed]
    st --> go[Start rehearsal]
    mo --> go
    go --> mb["makeBrief(moment, 0)"] --> brief([brief])
```

### BriefScreen

In: `brief`. Shows the lesson and example (skill) or the tip (moment), then the scene, partner and goal. Out: `talk` with the same brief.

### Talk

```mermaid
flowchart TD
    brief --> uc[useConversation]
    uc --> ui["status text, orb,<br/>partner's last line"]
    mic[Mic] --> tm[toggleMute]
    stuck[Stuck?] --> ah["askHint: setPaused(true),<br/>hint = loading"]
    ah --> gh[getHint] --> cur{still the latest request?}
    cur -- "no (closed or replaced)" --> ign([ignore])
    cur -- yes --> res[hint or failed]
    res -- Another --> ah
    res -- Close --> ch["closeHint: setPaused(false),<br/>hint = null"]
    type[Type] --> st{sendText: connected?}
    st -- no --> keep[line stays in the box]
    st -- yes --> sent[sent and added to transcript]
    clock[1 s interval] --> lim{">= 300 s?"}
    lim -- yes --> end_
    btn[End conversation] --> end_["end: stop()"]
    end_ --> fb(["feedback(brief, transcript)"])
```

### FeedbackScreen

```mermaid
flowchart TD
    in[brief, lines] --> sp{did you say anything?}
    sp -- no --> none[Nothing to review, nothing saved]
    sp -- yes --> load[Listening back...] --> req[getFeedback]
    req -- ok --> save["saveRound(ref, goalMet)"] --> show[Goal met or not,<br/>what worked, try next]
    req -- error --> fail[failed] -- Try again --> load
    show --> again["New round: makeBrief again<br/>new character and scene"] --> brief([brief])
    show --> done([path or event])
```

Leaving while feedback is still loading discards the round.

## 10. Build, config and checks

```mermaid
flowchart LR
    env[rep/.env<br/>EXPO_PUBLIC_GEMINI_KEY] --> build
    appjson[app.json<br/>mic permission, plugins] --> build
    pkg[package.json] --> npm[npm install] --> patch[postinstall: sed patches<br/>react-native-audio-api] --> build
    build[npx expo run:ios] --> dev[development build<br/>not Expo Go]
    checks["node check.ts<br/>npx tsc --noEmit"]
```

`check.ts` covers `pathStates`, `styleForRounds`, unique ids and `makeBrief`. `App.tsx`, `db.ts` and `gemini.ts` have no tests. `ios/` and `android/` are generated by Expo and not in Git. The `postinstall` script uses macOS `sed -i ''`, so `npm install` fails on Linux.
