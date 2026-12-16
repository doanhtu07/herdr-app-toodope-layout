# herdr-app-toodope-layout

TooDope layout for Herdr App.

![TooDope](TooDope/preview.png)

## Features

- **Spaces sidebar:** a full-height Spaces list with navigation and workspace actions.
  - Back/Forward buttons and Navigate back/forward commands revisit the panes you focused, across spaces and tabs
  - A recent-spaces picker from the clock button or the Recent spaces command
  - Active-terminal count for space
  - File-change count for space, summed across the unique projects in its panes
- **Agents panel:** open Agents from the top bar. The panel retains Herdr's status, grouping, sorting, pinning, and sub-agent controls, and agent and helper rows carry the green dot while their terminal has a foreground process.
- **Tabs:** an active-terminal dot with its count, helper terminals nested under their tab, plus Files, Changes, and Agents panel controls.
- **Pane header:** a green dot marks panes with a foreground process, and a button copies the pane's full context.
- **Bottom bar:** chosen-pane copy-path and VS Code actions, plus machine-wide active-terminal count and the chosen pane's branch and changed-file count. Click the active-terminal count to see active terminals grouped by space.
- **Command palette:** Navigate back, Navigate forward, Recent spaces, Copy path, Copy pane info, and Open in VS Code commands; the pane actions act on the focused-pane history or the chosen pane.
- **Fuzzy picker:** Cmd+P (Ctrl+P) opens every space, tab, and pane, including quiet spaces. Letters match in order with the best match first, matched letters light up, and ↑/↓, Enter, and Esc navigate, open, and close.

## Development

Install the repository's development tools and Git hooks with:

```sh
pnpm install
```

Husky runs `lint-staged` before commits and Commitlint checks Conventional Commit
messages. Prettier formats/checks JavaScript, JSON, Markdown, YAML, SVG, and
other supported text files with `pnpm format` and `pnpm format:check`.
Prettier does not format Python; after installing Ruff, run
`ruff format scripts/install.py scripts/uninstall.py`.

## Install or update

Requires Python 3.10 or newer. Run from this repository root:

```sh
python3 scripts/install.py
```

On Windows, use `py -3 scripts/install.py` if `python3` is not on PATH.

The installer checks `HERDR_APP_HOME`, `XDG_CONFIG_HOME/herdr-app`, and the
usual `~/.config/herdr-app` location (plus `%APPDATA%/herdr-app` on Windows).
To choose a config folder explicitly:

```sh
python3 scripts/install.py --config "/path/to/herdr-app"
```

It replaces `layouts/TooDope.json` and the package's `mods/toodope-*` folders,
and removes the retired `toodope-sidebar-tabs` mod. It adds the New space
command to Cmd+N (Ctrl+N) in `keys.json`, scoped to the TooDope layout, when
that key is available; a conflict is reported without being overwritten. It
also points Cmd+P and Ctrl+P at the TooDope picker in the TooDope layout while
those keys still hold Herdr's stock picker or palette, and reports a custom
binding without replacing it. It removes the recent-spaces key older versions
added, because recent spaces is a command now. It does not touch other layouts,
mods, settings, or Herdr-managed layout click state. After installation, select
it with:

```sh
herdr-app do layout.switch --name TooDope
```

## Agent resume

TooDope restores the window layout, not the programs inside it. Herdr resumes a
kept terminal only when the program reports an OSC 7577 resume command; a
program that does not report comes back as a shell in its last folder. This
repo does not install agent-side resume reporters.

## Uninstall

Run from the repository root:

```sh
python3 scripts/uninstall.py
```

Use `--config "/path/to/herdr-app"` to select a config folder explicitly. The
uninstaller removes TooDope's layout and packaged mods, plus the retired
sidebar-tabs mod. It removes only bindings whose actions still point to TooDope
recent-spaces, new-space, or picker actions; unrelated or subsequently changed
bindings, other layouts, settings, and Herdr-managed state are preserved.
If TooDope is currently open, switch to another installed layout in Herdr before
restarting the app.

The gallery-ready layout package is in `TooDope/` (`layouts/`, `mods/`,
`RECIPE.md`, and `preview.png`). The preview shows the recent-spaces picker over
a running terminal. The installer has no third-party Python dependencies and
makes no network requests. The `toodope-spaces` mod runs
`hc`, `git`, and `code` commands and reads Git metadata from the workspaces it
shows; these operations are part of its active-process, repository-status, and
open-in-VS-Code features.

## VS Code Remote SSH

For Remote SSH hosts to work correctly across Mac and Windows, exclude these
machine-specific settings from Settings Sync:

- `Remote.SSH: Config File` (`remote.SSH.configFile`)
- `Remote.SSH: Default Extensions` (`remote.SSH.defaultExtensions`)
- `Remote.SSH: Remote Platform` (`remote.SSH.remotePlatform`)

## Connect Herdr App to WSL

The current WSL workflow connects over SSH. We will treat WSL as another machine

Here's the short version:

### Step 1: Install and start the SSH server in WSL

```bash
sudo apt update && sudo apt install openssh-server -y
sudo service ssh start
```

With systemd enabled, use `sudo systemctl enable --now ssh` so it starts
automatically.

### Step 2: Generate a key on Windows

In PowerShell:

```powershell
ssh-keygen -t ed25519
```

Press Enter to accept the defaults.

### Step 3: Add the public key to WSL

Print the key in PowerShell and copy the whole line:

```powershell
type $env:USERPROFILE\.ssh\id_ed25519.pub
```

Then in WSL:

```bash
mkdir -p ~/.ssh
nano ~/.ssh/authorized_keys    # paste the line, save
chmod 700 ~/.ssh
chmod 600 ~/.ssh/authorized_keys
```

### Step 4: Connect

In PowerShell:

```powershell
ssh yourusername@localhost
```

Replace `yourusername` with the output of `whoami` in WSL. If `localhost`
doesn't work, use the IP from `wsl hostname -I`.

> Before connecting or reconnecting in VS Code or Herdr App, make sure you ran `wsl` on
> PowerShell at least once to start the WSL service
