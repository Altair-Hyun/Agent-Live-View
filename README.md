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
    A[Claude Code / Codex<br>edits a file] -->|PostToolUse hook| B[agent-live-view-edit.sh]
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
| `agent-live-view-edit.sh` | Edit hook (`PostToolUse`) | Tells the extension who changed which file, and how |
| `agent-live-view/prompt-hook.js` | Prompt hook (`UserPromptSubmit`) | Turns "#N" in your message into a precise location for the agent |

<details>
<summary><b>Under the hood</b></summary>

- **Why hooks?** A VS Code extension has no way to know what an agent just changed. So the agent's hook drops a small event file right after each edit, and the extension watches that folder. The folder is `chmod 700`, so other users can't read it.
- **Multiple windows:** each event is picked up only by the window that has that file's project open.
- **Building the replay:** before and after are diffed line by line, then narrowed down to characters inside each changed line. The difference is split into delete and type steps and played back in order.
- **Relay server:** a tiny server bound to `127.0.0.1` sits in front of your dev server. It injects one `<script>` tag into HTML responses and passes hot-reload (HMR) connections straight through. **Your project code is never modified.**
- **Matching changes to elements:** the visible text, `className` and CSS selectors of the changed lines are used to find elements on the page. It searches with the whole line's text first, then the changed fragment.
- **Number lifetime:** numbers count up (1, 2, 3…) during one request and reset when you send the next message.

</details>

## ✦ Install

**Requirements:** macOS · VS Code 1.90+ (the browser view needs a build with the integrated browser) · Node.js · `jq` `git` `curl` `lsof` · Claude Code or Codex running **inside** VS Code

### 1 · Get it

```bash
git clone https://github.com/Altair-Hyun/Agent-Live-View.git ~/Lab/Agent-Live-View
mkdir -p ~/.claude/hooks
ln -s ~/Lab/Agent-Live-View/agent-live-view-edit.sh ~/.claude/hooks/agent-live-view-edit.sh
ln -s ~/Lab/Agent-Live-View/agent-live-view        ~/.claude/hooks/agent-live-view
```

> Symlinks instead of copies: one `git pull` keeps the hooks up to date.

### 2 · Install the extension

**Easiest:** grab `agent-live-view-*.vsix` from the [latest release](https://github.com/Altair-Hyun/Agent-Live-View/releases/latest), then in VS Code open Extensions → `···` → **Install from VSIX…**

Or from the command line:

```bash
code --install-extension agent-live-view-0.3.2.vsix
```

<details>
<summary>Build it yourself</summary>

```bash
cd ~/Lab/Agent-Live-View/agent-live-view
npx --yes @vscode/vsce package --skip-license --no-dependencies -o agent-live-view.vsix
code --install-extension agent-live-view.vsix
```
</details>

### 3 · Register the hooks

<details open>
<summary><b>Claude Code</b> — <code>~/.claude/settings.json</code></summary>

```json
{
  "hooks": {
    "PostToolUse": [
      { "matcher": "Edit|Write|MultiEdit",
        "hooks": [{ "type": "command", "timeout": 10,
          "command": "bash \"$HOME/.claude/hooks/agent-live-view-edit.sh\"" }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "timeout": 5,
          "command": "N=$(command -v node); [ -x \"$N\" ] && \"$N\" \"$HOME/.claude/hooks/agent-live-view/prompt-hook.js\"; exit 0" }] }
    ]
  }
}
```
</details>

<details>
<summary><b>Codex</b> — <code>~/.codex/hooks.json</code></summary>

```json
{
  "hooks": {
    "PostToolUse": [
      { "matcher": "^apply_patch$",
        "hooks": [{ "type": "command", "timeout": 10,
          "command": "bash \"$HOME/.claude/hooks/agent-live-view-edit.sh\"" }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "timeout": 5,
          "command": "N=$(command -v node); [ -x \"$N\" ] && \"$N\" \"$HOME/.claude/hooks/agent-live-view/prompt-hook.js\"; exit 0" }] }
    ]
  }
}
```

Codex asks you to trust new hooks once (Settings → Hooks, or `/hooks`).
</details>

Already have hooks on the same event? Just add another entry to the array.

**That's it.** Hand your agent a task and watch.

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

Every switch is a checkbox in VS Code Settings — search for `agentLiveView`.

| Environment variable | Description |
|---|---|
| `AGENT_LIVE_VIEW_DISABLE=1` | Temporarily disable the edit hook |
| `AGENT_LIVE_VIEW_PREVIEW_URL` | Set the dev server URL yourself (auto-detected by default) |

## ✦ Honest limits

- **Matching changes to elements is a best guess.** If the same text appears in several places, all of them get marked. Logic-only changes with nothing visible only show up in the list.
- **The replay is a reenactment.** The file is already saved, so the browser may update before the replay finishes.
- **The address bar shows the relay URL.** Its port changes whenever the extension restarts.
- Tested on macOS only.

## ✦ Development

```bash
node --test agent-live-view/test/*.test.js   # extension: replay · numbers · relay (35 tests)
bash agent-live-view-edit.test.sh            # edit hook (14 tests)
```

No npm dependencies — just Node.js built-ins and the VS Code API.

## ✦ Uninstall

```bash
code --uninstall-extension altair.agent-live-view
rm -rf ~/.claude/hooks/agent-live-view ~/.claude/hooks/agent-live-view-edit.sh ~/.claude/agent-live-view
```

Then remove the hook entries from `~/.claude/settings.json` and `~/.codex/hooks.json`.

---

<p align="center"><sub>Made by <b>Altair</b> · built with Claude Code</sub></p>
