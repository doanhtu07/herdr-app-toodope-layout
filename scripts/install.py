#!/usr/bin/env python3
"""Install or update the TooDope layout in a Herdr app config directory."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import stat
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "TooDope"
PREVIEW = SOURCE / "preview.png"

SHORTCUT_SECTION = "layout:TooDope"

# Action names older installs bound to Cmd+Shift+J / Ctrl+Shift+J. Recent
# spaces is a palette command now; the names are kept so the installer and
# uninstaller can remove bindings they created.
RECENT_SPACES_ACTION = "toodope-workspace-status.recent"
LEGACY_RECENT_SPACES_ACTION = "toodope-spaces.recent"
RETIRED_RECENT_SPACES_ACTIONS = (
    RECENT_SPACES_ACTION,
    LEGACY_RECENT_SPACES_ACTION,
)

NEW_SPACE_ACTION = "toodope-workspace-status.new-space"
NEW_SPACE_KEY = "cmd-n"
NEW_SPACE_DEFAULT = "space.new"

PICKER_ACTION = "mod.open:toodope-picker"
# The stock Cmd+P/Ctrl+P picker and the stock command palette can be replaced:
# either of those is the shortcut the person already had, not a custom choice.
PICKER_STOCK_ACTIONS = ("mod.open:picker", "app.palette")
PICKER_KEYS = ("ctrl-p", "cmd-p")

RETIRED_MODS = ("toodope-sidebar-tabs",)


def retired_shortcut_for_platform(platform: str | None = None) -> tuple[str, str]:
    """Return the key older versions used for recent spaces, and its label."""
    platform = platform or sys.platform
    if platform == "darwin":
        return "cmd-shift-j", "Cmd+Shift+J"
    return "ctrl-shift-j", "Ctrl+Shift+J"


def new_space_label(platform: str | None = None) -> str:
    """The friendly name of the New space key on this OS."""
    return "Cmd+N" if (platform or sys.platform) == "darwin" else "Ctrl+N"


def config_candidates() -> list[Path]:
    candidates: list[Path] = []

    if os.name == "nt":
        appdata = os.environ.get("APPDATA")
        if appdata:
            candidates.append(Path(appdata) / "herdr-app")

    xdg = os.environ.get("XDG_CONFIG_HOME")
    if xdg:
        candidates.append(Path(xdg) / "herdr-app")

    home = Path.home()
    candidates.append(home / ".config" / "herdr-app")

    # Keep order while removing duplicates.
    return list(dict.fromkeys(p.expanduser() for p in candidates))


def find_config(explicit: str | None) -> Path:
    override = explicit or os.environ.get("HERDR_APP_HOME")

    if override:
        path = Path(override).expanduser().resolve()
        if not path.is_dir():
            raise RuntimeError(f"Herdr config folder does not exist: {path}")
        return path

    for path in config_candidates():
        if path.is_dir():
            return path.resolve()

    tried = "\n  ".join(str(path) for path in config_candidates())

    raise RuntimeError(
        "Could not find an existing Herdr config folder. Set HERDR_APP_HOME or "
        f"pass --config PATH. Searched:\n  {tried}"
    )


def remove_path(path: Path) -> None:
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.is_dir():
        shutil.rmtree(path)


def validate_sources() -> tuple[tuple[str, ...], tuple[str, ...]]:
    layouts = SOURCE / "layouts"
    mods = SOURCE / "mods"
    layout_names = tuple(sorted(path.name for path in layouts.glob("*.json")))
    mod_names: tuple[str, ...] = ()
    if mods.is_dir():
        mod_names = tuple(
            sorted(
                path.name
                for path in mods.iterdir()
                if path.is_dir() and path.name.startswith("toodope-")
            )
        )

    if not layout_names:
        raise RuntimeError(f"No packaged layouts found: {layouts}")
    if not PREVIEW.is_file():
        raise RuntimeError(f"No packaged layout preview found: {PREVIEW}")
    if not mod_names:
        raise RuntimeError(f"No packaged TooDope mods found: {mods}")

    for name in mod_names:
        folder = SOURCE / "mods" / name
        if not (folder / "main.js").is_file() or not (folder / "mod.json").is_file():
            raise RuntimeError(f"Packaged mod is incomplete: {folder}")

    return layout_names, mod_names


def read_keys(path: Path) -> tuple[dict | None, str | None]:
    """Read keys.json, returning (bindings, problem)."""
    try:
        contents = path.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        if path.is_symlink():
            return None, f"left dangling symlink {path} unchanged."
        return {}, None
    except (OSError, UnicodeError) as exc:
        return None, f"left {path} unchanged ({exc})."

    try:
        keys = json.loads(contents)
    except json.JSONDecodeError as exc:
        return None, f"left {path} unchanged ({exc})."

    if not isinstance(keys, dict):
        return None, f"left {path} unchanged; expected a JSON object."

    return keys, None


def write_keys(path: Path, keys: dict) -> str | None:
    """Replace keys.json atomically, following a symlink. Returns an error text."""
    write_path = path
    temporary_path: Path | None = None
    try:
        if path.is_symlink():
            write_path = path.resolve(strict=True)
        try:
            mode = stat.S_IMODE(write_path.stat().st_mode)
        except FileNotFoundError:
            mode = 0o600
        with tempfile.NamedTemporaryFile(
            "w",
            encoding="utf-8",
            newline="\n",
            prefix=f".{write_path.name}.",
            suffix=".tmp",
            dir=write_path.parent,
            delete=False,
        ) as temporary:
            temporary_path = Path(temporary.name)
            json.dump(keys, temporary, indent=2, ensure_ascii=False)
            temporary.write("\n")
        os.chmod(temporary_path, mode)
        os.replace(temporary_path, write_path)
    except OSError as exc:
        if temporary_path is not None:
            try:
                temporary_path.unlink(missing_ok=True)
            except OSError:
                pass
        return str(exc)
    return None


def remove_shortcut(
    config: Path, platform: str | None = None
) -> tuple[str | None, bool]:
    """Remove the recent-spaces key older versions added; it is a command now."""
    path = config / "keys.json"
    key, label = retired_shortcut_for_platform(platform)
    keys, problem = read_keys(path)
    if problem:
        return (
            f"Warning: {problem} remove {label} from keys.json manually.",
            True,
        )

    bindings = keys.get(SHORTCUT_SECTION)
    if not isinstance(bindings, dict):
        return (None, False)
    if bindings.get(key) not in RETIRED_RECENT_SPACES_ACTIONS:
        return (None, False)

    del bindings[key]
    if not bindings:
        del keys[SHORTCUT_SECTION]
    error = write_keys(path, keys)
    if error:
        return (f"Warning: couldn't remove {label} from {path}: {error}.", True)

    return (
        f"Removed {label}; Recent spaces is a command now.",
        False,
    )


def merge_new_space(config: Path, platform: str | None = None) -> tuple[str, bool]:
    """Point the New space key at TooDope's insert-after-selected command."""
    path = config / "keys.json"
    label = new_space_label(platform)
    manual = (
        f"add {NEW_SPACE_KEY}: {NEW_SPACE_ACTION} under {SHORTCUT_SECTION!r} "
        "in keys.json manually."
    )
    keys, problem = read_keys(path)
    if problem:
        return (f"Warning: {problem} {manual}", True)

    # A layout binding wins over these, but a different binding there means the
    # person already chose what this key does; leave it alone.
    for section_name in ("global", "terminal"):
        bindings = keys.get(section_name, {})
        if not isinstance(bindings, dict):
            return (
                f"Warning: left {path} unchanged; {section_name!r} must be an object.",
                True,
            )
        bound = bindings.get(NEW_SPACE_KEY, NEW_SPACE_DEFAULT)
        if bound != NEW_SPACE_DEFAULT:
            return (
                f"Warning: {label} is already bound to {bound!r} in "
                f"{section_name!r}; left {path} unchanged.",
                True,
            )

    layout_bindings = keys.setdefault(SHORTCUT_SECTION, {})
    current = layout_bindings.get(NEW_SPACE_KEY, NEW_SPACE_DEFAULT)
    if current == NEW_SPACE_ACTION:
        return (f"{label} already adds a space next to the selected one.", False)
    if current != NEW_SPACE_DEFAULT:
        return (
            f"Warning: {label} is already bound to {current!r} in "
            f"{SHORTCUT_SECTION!r}; left {path} unchanged.",
            True,
        )

    layout_bindings[NEW_SPACE_KEY] = NEW_SPACE_ACTION
    error = write_keys(path, keys)
    if error:
        return (f"Warning: couldn't add {label} to {path}: {error}.", True)

    return (
        f"Added {label}: adds a space next to the selected one in the TooDope layout.",
        False,
    )


def picker_keys(platform: str | None = None) -> tuple[str, ...]:
    """The picker keys this OS can use. Cmd is macOS-only; Ctrl+P fits elsewhere."""
    platform = platform or sys.platform
    if platform == "darwin":
        return PICKER_KEYS
    return ("ctrl-p",)


def picker_labels(keys: tuple[str, ...]) -> str:
    """A friendly list for installer messages, such as ``Cmd+P and Ctrl+P``."""
    labels = {"cmd-p": "Cmd+P", "ctrl-p": "Ctrl+P"}
    return " and ".join(labels.get(key, key) for key in keys)


def merge_picker_keys(config: Path, platform: str | None = None) -> tuple[str, bool]:
    """Point Cmd+P/Ctrl+P at the TooDope picker, leaving custom bindings alone."""
    path = config / "keys.json"
    wanted = picker_keys(platform)
    label = picker_labels(wanted)
    manual = (
        f"add {', '.join(f'{key}: {PICKER_ACTION}' for key in wanted)} "
        f"under {SHORTCUT_SECTION!r} in keys.json manually."
    )
    keys, problem = read_keys(path)
    if problem:
        return (f"Warning: {problem} {manual}", True)

    changed: list[str] = []
    blocked: list[tuple[str, str, str]] = []

    for key in wanted:
        # A custom global or terminal binding is the person's choice; do not
        # take it away just because this package has a nicer picker.
        taken = None
        for section_name in ("global", "terminal"):
            bindings = keys.get(section_name, {})
            if not isinstance(bindings, dict):
                return (
                    f"Warning: left {path} unchanged; "
                    f"{section_name!r} must be an object.",
                    True,
                )
            bound = bindings.get(key)
            if bound is not None and bound not in PICKER_STOCK_ACTIONS:
                if bound != PICKER_ACTION:
                    taken = (section_name, bound)
                    break

        if taken:
            blocked.append((key, taken[0], taken[1]))
            continue

        layout_bindings = keys.setdefault(SHORTCUT_SECTION, {})
        if not isinstance(layout_bindings, dict):
            return (
                f"Warning: left {path} unchanged; {SHORTCUT_SECTION!r} must be "
                "an object.",
                True,
            )

        current = layout_bindings.get(key)
        if current == PICKER_ACTION:
            continue
        if current is not None and current not in PICKER_STOCK_ACTIONS:
            blocked.append((key, SHORTCUT_SECTION, current))
            continue

        layout_bindings[key] = PICKER_ACTION
        changed.append(key)

    if changed:
        error = write_keys(path, keys)
        if error:
            return (f"Warning: couldn't set {label} in {path}: {error}.", True)

    messages = []
    if changed:
        messages.append(
            f"Set {picker_labels(tuple(changed))} to open the TooDope picker "
            "in the TooDope layout."
        )
    for key, section_name, bound in blocked:
        messages.append(
            f"Left {key} alone because {section_name!r} is {bound!r}; "
            f"set {key}: {PICKER_ACTION} under {SHORTCUT_SECTION!r} by hand to "
            "use the TooDope picker there."
        )
    if not messages:
        verb = "opens" if len(wanted) == 1 else "open"
        messages.append(f"{label} already {verb} the TooDope picker.")
    return (" ".join(messages), bool(blocked))


def install(config: Path) -> int:
    layout_names, mod_names = validate_sources()
    layouts = config / "layouts"
    mods = config / "mods"
    layouts.mkdir(parents=True, exist_ok=True)
    mods.mkdir(parents=True, exist_ok=True)

    # Replace shipped mods, and retire these package-owned mods from prior versions.
    for name in layout_names:
        remove_path(layouts / name)
    for name in (*mod_names, *RETIRED_MODS):
        remove_path(mods / name)

    for name in layout_names:
        shutil.copy2(SOURCE / "layouts" / name, layouts / name)
    # The layout's root "preview" points at layouts/TooDope.png; Herdr resolves
    # that path from its home folder.
    shutil.copy2(PREVIEW, layouts / "TooDope.png")
    for name in mod_names:
        shutil.copytree(SOURCE / "mods" / name, mods / name)

    message, warning = remove_shortcut(config)
    if message:
        print(message, file=sys.stderr if warning else sys.stdout)
    message, warning = merge_new_space(config)
    print(message, file=sys.stderr if warning else sys.stdout)
    message, warning = merge_picker_keys(config)
    print(message, file=sys.stderr if warning else sys.stdout)

    return len(mod_names)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--config", help="Herdr config folder (overrides auto-detection)"
    )
    args = parser.parse_args()

    try:
        config = find_config(args.config)
        mod_count = install(config)
    except (OSError, RuntimeError) as exc:
        print(f"TooDope install failed: {exc}", file=sys.stderr)
        return 1

    print(f"Installed TooDope layout and {mod_count} mods into {config}")
    print("Select it in Herdr with: herdr-app do layout.switch --name TooDope")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
