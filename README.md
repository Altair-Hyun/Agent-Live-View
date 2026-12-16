<p align="center">
  <img src="docs/altair.png" width="120" alt="Altair">
</p>

<h1 align="center">Agent Live View</h1>

<p align="center">
  <b>Watch your AI agent write code — live, keystroke by keystroke, right inside VS Code.</b>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/VS%20Code-1.90%2B-007ACC?logo=visualstudiocode&logoColor=white" alt="VS Code 1.90+">
  <img src="https://img.shields.io/badge/Claude%20Code-supported-D97757" alt="Claude Code">
  <img src="https://img.shields.io/badge/Codex-supported-3B82F6" alt="Codex">
  <img src="https://img.shields.io/badge/dependencies-0-2EA44F" alt="zero dependencies">
</p>

<p align="center">
  <img src="docs/hero.gif" alt="Claude Code's named cursor types two edits into Toolbar.jsx; each changed line glows green and gets a number, the built-in browser boxes the same elements as ① and ②, and saying '#2 make it orange' tells the agent it means src/Toolbar.jsx line 17">
</p>

---

Running Claude Code or Codex in bypass mode is fast. It is also blind: the files change, and you find out afterwards.

**Agent Live View closes that gap.** The moment an agent edits a file, VS Code replays the edit beside you **one keystroke at a time**. If the change shows up on screen, the browser **marks the exact spot with a number**. Don't like it? Just say "**#2**, make it bigger".

## ✦ What it does

### ⌨️ Keystroke replay
Edits aren't pasted in all at once. They're **typed out** like a person would, at about 45 characters per second, with a little natural jitter. Text about to be removed flashes red before it goes, and the view follows the caret.

### 🏷️ A cursor with a name
The caret carries a name tag: **`Claude Code`** in orange, **`Codex`** in blue. Subagents are labeled too, so you always know who touched what.

### 🟩 Six-second highlight
When the replay ends, the changed lines glow green for 6 seconds and then fade out. A numbered badge (①②③) stays at the end of each line.

### 🔍 Numbered boxes in the browser
Edit a UI file (JSX, CSS, HTML…) and your dev server opens in **VS Code's built-in browser**, in its own pane. Every changed element gets a **numbered green box**. Click an item in the floating "Changed this time" panel to jump to that spot.

### 💬 Talk in numbers
```
You           ▸ Make #2 orange
Agent receives ▸ #2 = src/styles.css line 82 (.page-bar-name)
```
No more "not that title, the button on the right…". Say the number, and the agent knows the **exact file, line and element**.

### 🕘 Request history
Every request is kept in a sidebar (its own Activity Bar icon): session name, time, files, `+/-` lines and the commit it ended up in.
- **▶ Replay** an old request in a new tab, next to the current ones.
- **Before / after screens:** the browser page is saved right before a request and once its changes show up, and opens again in the built-in browser with that request's numbered boxes.
- **Diff** any file of the request, **resume the conversation** in a terminal (`claude --resume` / `codex resume`).
- Agents can search it too: a small skill tells Claude Code and Codex to run `history.js list | search | show` when you mention an earlier change.

Kept on your disk only, per project: the latest 100 requests, for 15 days. Change both from the ⚙ button in the sidebar.

### 🧘 Stays out of your way
- Your real files are never touched. The replay runs in a read-only view.
- Keyboard focus stays where you left it.
- Each file the agent edits in one request gets **its own tab** in the agent pane, so you can click back to earlier files (numbers included). The tabs are cleared when the next request starts editing.

## ✦ Layout

```
┌──────────────────┬──────────────────────────────────┐
│                  │  ◉ App.jsx · Claude Code          │
│                  │                                   │
│   Your pane      │    <button className="primary">   │
│                  │      Save PDF▍Claude Code   ①      │
│   code ·         │    </button>     ▲ typed live     │
│   terminal ·     ├──────────────────────────────────┤
│   agent chat     │  ◉ Built-in browser               │
│                  │    ①┌──────────┐  ┌ Changed this time ┐│
│                  │     │ Save PDF │  │ ① Save PDF        ││
│                  │     └──────────┘  │ ② .page-title     ││
│                  │                   └──────────────────┘│
└──────────────────┴──────────────────────────────────┘
```

## ✦ How it works

```mermaid
flowchart LR
    A[Claude Code / Codex<br>edits a file] -->|PostToolUse hook| B[edit-hook.js]
    B -->|event file| C[(~/.claude/agent-live-view/inbox)]
    C --> D[VS Code extension]
    D --> E[Agent pane<br>keystroke replay + highlight]
    D --> F[Relay server<br>127.0.0.1:random port]
    F --> G[Built-in browser<br>numbered boxes]
    H[You: '#2 …'] -->|UserPromptSubmit hook| I[prompt-hook.js]
    I -->|file · line · element| A
```

| Piece | Type | Role |
|---|---|---|
| `agent-live-view/` | VS Code extension | Replay, named cursor, highlight, relay server, numbered boxes |
| `agent-live-view/edit-hook.js` | Edit hook (`PostToolUse`) | Tells the extension who changed which file, and how |
| `agent-live-view/prompt-hook.js` | Prompt hook (`UserPromptSubmit`) | Turns "#N" in your message into a precise location for the agent |
| `agent-live-view/history.js` | Command (+ skill) | Lets you and your agents list, search and show past requests |

<details>
<summary><b>Under the hood</b></summary>

- **Why hooks?** A VS Code extension has no way to know what an agent just changed. So the agent's hook drops a small event file right after each edit, and the extension watches that folder. The folder is `chmod 700`, so other users can't read it.
- **Multiple windows:** each event is picked up only by the window that has that file's project open.
- **Building the replay:** before and after are diffed line by line, then narrowed down to characters inside each changed line. The difference is split into delete and type steps and played back in order.
- **Relay server:** a tiny server bound to `127.0.0.1` sits in front of your dev server. It injects one `<script>` tag into HTML responses and passes hot-reload (HMR) connections straight through. It only answers requests addressed to itself (`127.0.0.1`/`localhost` on its port): another host (DNS rebinding) or another site's origin gets 403. **Your project code is never modified.**
- **Matching changes to elements:** the visible text, `className` and CSS selectors of the changed lines are used to find elements on the page. It searches with the whole line's text first, then the changed fragment.
- **Number lifetime:** numbers count up (1, 2, 3…) during one request and reset when you send the next message.
- **History:** file contents are stored under their git blob id, so identical contents are kept once and the commit is found with `git log --find-object`. Screens are a copy of the page (HTML + the CSS rules in effect), without scripts or password values.

</details>

## ✦ Install

**Requirements:** macOS or Windows · VS Code 1.90+ (with the integrated browser) · [Node.js](https://nodejs.org/) · Claude Code (2.1.139+) or Codex running **inside** VS Code

1. Grab `agent-live-view-*.vsix` from the [latest release](https://github.com/Altair-Hyun/Agent-Live-View/releases/latest), then in VS Code open Extensions → `···` → **Install from VSIX…**
2. On first start it asks: **"Register the hooks?"** → click **등록 (Register)**. Missed it? Run **Agent Live View: 훅 등록** from the Command Palette.
3. **Codex only:** trust the new hooks once with `/hooks`.
4. Start a new agent session. That's it — hand your agent a task and watch.

<details>
<summary>What "Register" does</summary>

- Copies the hook scripts to `~/.claude/agent-live-view/hooks/` (refreshed whenever the extension updates).
- Adds two entries — an edit hook and a prompt hook — to `~/.claude/settings.json` (Claude Code) and `~/.codex/hooks.json` (Codex, or `$CODEX_HOME`), only for agents that are installed.
- Leaves every other hook alone, never adds duplicates, and keeps the previous file as `.bak`.
- Claude Code runs the hook as `node <script>` with no shell in between, so it behaves the same on macOS and Windows. Codex gets a `commandWindows` line for PowerShell.
- **Agent Live View: 훅 해제** removes exactly those entries.
- The edit hook only writes while the extension is running (it checks a per-window marker in `~/.claude/agent-live-view/alive/`), so a disabled or removed extension leaves nothing behind.
</details>

<details>
<summary>Build it yourself</summary>

```bash
git clone https://github.com/Altair-Hyun/Agent-Live-View.git
cd Agent-Live-View/agent-live-view
npx --yes @vscode/vsce package --skip-license --no-dependencies -o agent-live-view.vsix
code --install-extension agent-live-view.vsix
```
</details>

## ✦ Orca

The same replay also runs inside [Orca](https://github.com/stablyai/orca), as a plugin in `orca-plugin/` (the VS Code extension is untouched). Edits made by Claude Code or Codex in an Orca chat or terminal are typed out in a right-sidebar panel, and UI changes open the web view as a right-hand split with the same numbered boxes.

```bash
orca plugin install ./orca-plugin   # approve the access Orca lists
```

Then press **Register** in the Agent Live View panel and start a new agent session. It keeps its own hooks and data (`~/.claude/orca-live-view`), so it never removes the VS Code extension's entries or vice versa. Details, limits and uninstall: [docs/08-orca-plugin.md](docs/08-orca-plugin.md) (Korean).

## ✦ Settings

| Setting | Default | Description |
|---|---|---|
| `agentLiveView.enabled` | `true` | Master switch (also via the **Agent Live View** status bar button) |
| `agentLiveView.typingReplay` | `true` | Type edits out keystroke by keystroke; off shows the result at once |
| `agentLiveView.typingSpeed` | `45` | Characters typed per second |
| `agentLiveView.highlightSeconds` | `6` | How long changed lines stay highlighted (`0` = off) |
| `agentLiveView.openBrowser` | `true` | Open the built-in browser when a UI file changes |
| `agentLiveView.numberBadges` | `true` | Numbered boxes in the browser, the "Changed this time" list and the code |
| `agentLiveView.numberReferences` | `true` | Tell the agent what "#2" / "2번" points to |
| `agentLiveView.agents.claudeCode` | `true` | Show edits made by Claude Code |
| `agentLiveView.agents.codex` | `true` | Show edits made by Codex |
| `agentLiveView.historyMaxRequests` | `100` | Requests kept per project in the history (1–1000) |
| `agentLiveView.historyDays` | `15` | Days requests are kept, 1–365 (whichever limit is hit first) |

Every switch is a checkbox in VS Code Settings — search for `agentLiveView`.

| Environment variable | Description |
|---|---|
| `AGENT_LIVE_VIEW_DISABLE=1` | Temporarily disable the edit hook |
| `AGENT_LIVE_VIEW_PREVIEW_URL` | Set the dev server URL yourself (auto-detected by default) |

## ✦ Honest limits

- **Matching changes to elements is a best guess.** If the same text appears in several places, all of them get marked. Logic-only changes with nothing visible only show up in the list.
- **The replay is a reenactment.** The file is already saved, so the browser may update before the replay finishes.
- **The address bar shows the relay URL.** Its port changes whenever the extension restarts.
- Checked by hand on macOS. Windows and Linux run the automated tests on every push; a hands-on Windows check is still to come.

## ✦ Development

```bash
node --test "agent-live-view/test/*.test.js"   # replay · numbers · relay · hooks · history (73 tests)
```

No npm dependencies — just Node.js built-ins and the VS Code API.

## ✦ Uninstall

Just uninstall the extension. On the next VS Code restarts, VS Code runs the extension's uninstall script, which removes only our hook entries (keeping a `.bak`) and our history skill, and deletes `~/.claude/agent-live-view` (request history included). Until then the hooks stay registered but write nothing, because the extension is no longer running.

If you use the extension in two editors (say VS Code and Cursor), uninstalling it from one removes the hook entries for both: run **Agent Live View: 훅 등록** again in the other.

---

<p align="center"><sub>Made by <b>Altair</b> · built with Claude Code</sub></p>
