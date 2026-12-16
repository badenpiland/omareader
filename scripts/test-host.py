#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Exercise the native host against a fake Omarchy theme directory."""

import json
import os
import struct
import subprocess
import sys
import tempfile
import time
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HOST = ROOT / "host" / "omareader-host"
REAL_STATE = Path.home() / ".local/state/omarchy"


def read_exact(stream, size):
    chunks = []
    remaining = size
    while remaining:
        block = stream.read(remaining)
        if not block:
            raise AssertionError("host closed stdout")
        chunks.append(block)
        remaining -= len(block)
    return b"".join(chunks)


def read_message(stream):
    size = struct.unpack("<I", read_exact(stream, 4))[0]
    return json.loads(read_exact(stream, size))


def write_message(stream, payload):
    data = json.dumps(payload).encode()
    stream.write(struct.pack("<I", len(data)))
    stream.write(data)
    stream.flush()


def write_theme(current, name, background, foreground, mode):
    theme = current / "theme"
    if theme.exists():
        for child in theme.iterdir():
            child.unlink()
        theme.rmdir()
    theme.mkdir()
    (theme / "colors.toml").write_text(
        "\n".join(
            [
                f'mode = "{mode}"',
                f'background = "{background}"',
                f'foreground = "{foreground}"',
                'selection = "#112233"',
                "",
            ]
        ),
        encoding="utf-8",
    )
    (current / "theme.name").write_text(f"{name}\n", encoding="utf-8")


def test_dump_matches_live_theme():
    colors = REAL_STATE / "current" / "theme" / "colors.toml"
    if not colors.is_file():
        print("skip live dump; no current theme")
        return
    with colors.open("rb") as handle:
        parsed = tomllib.load(handle)
    dumped = json.loads(
        subprocess.check_output([str(HOST), "--dump"], text=True)
    )
    assert dumped["background"] == parsed["background"].lower()
    assert dumped["foreground"] == parsed["foreground"].lower()
    assert dumped["mode"] == parsed["mode"]
    print(f"live theme {dumped['theme']} {dumped['mode']} {dumped['background']}")


def test_swap_pushes_a_new_palette():
    with tempfile.TemporaryDirectory() as tmp:
        state = Path(tmp)
        current = state / "current"
        current.mkdir()
        write_theme(current, "paper", "#dfe4c4", "#1c2d28", "light")
        env = os.environ.copy()
        env["OMAREADER_STATE_DIR"] = str(state)
        proc = subprocess.Popen(
            [str(HOST)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            bufsize=0,
        )
        try:
            first = read_message(proc.stdout)
            assert first["theme"] == "paper"
            assert first["mode"] == "light"
            assert first["background"] == "#dfe4c4"
            write_message(proc.stdin, {"type": "hello"})
            again = read_message(proc.stdout)
            assert again["background"] == "#dfe4c4"

            nxt = current / "next-theme"
            nxt.mkdir()
            (nxt / "colors.toml").write_text(
                'mode = "dark"\nbackground = "#1a1b26"\nforeground = "#a9b1d6"\n',
                encoding="utf-8",
            )
            os.replace(current / "theme", current / "old-theme")
            os.replace(nxt, current / "theme")
            (current / "theme.name").write_text("tokyo-night\n", encoding="utf-8")

            deadline = time.monotonic() + 3
            seen = first
            while time.monotonic() < deadline:
                if select_ready(proc.stdout):
                    seen = read_message(proc.stdout)
                    if (
                        seen.get("background") == "#1a1b26"
                        and seen.get("theme") == "tokyo-night"
                    ):
                        break
                else:
                    time.sleep(0.05)
            assert seen["theme"] == "tokyo-night", seen
            assert seen["mode"] == "dark", seen
            assert seen["background"] == "#1a1b26", seen
            assert seen["foreground"] == "#a9b1d6", seen
        finally:
            proc.kill()
            proc.wait(timeout=2)
            err = proc.stderr.read().decode()
            if err:
                print(err, file=sys.stderr)
    print("theme swap published")


def select_ready(stream):
    import select

    ready, _, _ = select.select([stream], [], [], 0)
    return ready


def test_stdin_close_exits():
    with tempfile.TemporaryDirectory() as tmp:
        state = Path(tmp)
        current = state / "current"
        current.mkdir()
        write_theme(current, "paper", "#dfe4c4", "#1c2d28", "light")
        env = os.environ.copy()
        env["OMAREADER_STATE_DIR"] = str(state)
        proc = subprocess.Popen(
            [str(HOST)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            bufsize=0,
        )
        try:
            first = read_message(proc.stdout)
            assert first["type"] == "palette"
            proc.stdin.close()
            started = time.monotonic()
            proc.wait(timeout=1)
            assert time.monotonic() - started < 1
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=2)
    print("stdin close exits")


def test_invalid_utf8_still_answers_hello():
    with tempfile.TemporaryDirectory() as tmp:
        state = Path(tmp)
        current = state / "current"
        current.mkdir()
        write_theme(current, "paper", "#dfe4c4", "#1c2d28", "light")
        env = os.environ.copy()
        env["OMAREADER_STATE_DIR"] = str(state)
        proc = subprocess.Popen(
            [str(HOST)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            bufsize=0,
        )
        try:
            first = read_message(proc.stdout)
            assert first["type"] == "palette"
            body = b"\xff\xfe"
            proc.stdin.write(struct.pack("<I", len(body)))
            proc.stdin.write(body)
            proc.stdin.flush()
            write_message(proc.stdin, {"type": "hello"})
            deadline = time.monotonic() + 2
            seen = None
            while time.monotonic() < deadline:
                if select_ready(proc.stdout):
                    seen = read_message(proc.stdout)
                    break
                time.sleep(0.05)
            assert seen and seen["type"] == "palette", seen
            assert seen["background"] == "#dfe4c4"
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.wait(timeout=2)
    print("invalid utf-8 skipped")


def test_transient_missing_theme():
    with tempfile.TemporaryDirectory() as tmp:
        state = Path(tmp)
        current = state / "current"
        current.mkdir()
        write_theme(current, "paper", "#dfe4c4", "#1c2d28", "light")
        env = os.environ.copy()
        env["OMAREADER_STATE_DIR"] = str(state)
        proc = subprocess.Popen(
            [str(HOST)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            bufsize=0,
        )
        try:
            first = read_message(proc.stdout)
            assert first["theme"] == "paper"
            theme = current / "theme"
            for child in theme.iterdir():
                child.unlink()
            theme.rmdir()
            time.sleep(0.3)
            write_theme(current, "harbor", "#112233", "#ddeeff", "dark")
            deadline = time.monotonic() + 2
            messages = []
            while time.monotonic() < deadline:
                if select_ready(proc.stdout):
                    messages.append(read_message(proc.stdout))
                    if messages[-1].get("theme") == "harbor":
                        time.sleep(0.4)
                        while select_ready(proc.stdout):
                            messages.append(read_message(proc.stdout))
                        break
                else:
                    time.sleep(0.05)
            errors = [message for message in messages if message.get("type") == "error"]
            assert not errors, messages
            palettes = [
                message for message in messages if message.get("type") == "palette"
            ]
            assert len(palettes) == 1, messages
            assert palettes[0]["background"] == "#112233"
            assert palettes[0]["foreground"] == "#ddeeff"
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.wait(timeout=2)
    print("transient missing theme hidden")


def start_host(state):
    env = os.environ.copy()
    env["OMAREADER_STATE_DIR"] = str(state)
    return subprocess.Popen(
        [str(HOST)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        bufsize=0,
    )


def test_oversized_theme_file_is_rejected():
    with tempfile.TemporaryDirectory() as tmp:
        state = Path(tmp)
        current = state / "current"
        current.mkdir()
        write_theme(current, "paper", "#dfe4c4", "#1c2d28", "light")
        colors = current / "theme" / "colors.toml"
        colors.write_bytes(b"x" * (64 * 1024 + 1))
        result = subprocess.run(
            [str(HOST), "--dump"],
            env={**os.environ, "OMAREADER_STATE_DIR": str(state)},
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode != 0, result.stdout
        assert "too large" in result.stderr
    print("oversized theme file rejected")


def test_theme_name_is_truncated():
    with tempfile.TemporaryDirectory() as tmp:
        state = Path(tmp)
        current = state / "current"
        current.mkdir()
        name = "n" * 150
        write_theme(current, name, "#dfe4c4", "#1c2d28", "light")
        dumped = json.loads(
            subprocess.check_output(
                [str(HOST), "--dump"],
                env={**os.environ, "OMAREADER_STATE_DIR": str(state)},
                text=True,
            )
        )
        assert dumped["theme"] == "n" * 100
    print("theme name truncated")


def test_deep_json_still_answers_hello():
    with tempfile.TemporaryDirectory() as tmp:
        state = Path(tmp)
        current = state / "current"
        current.mkdir()
        write_theme(current, "paper", "#dfe4c4", "#1c2d28", "light")
        proc = start_host(state)
        try:
            first = read_message(proc.stdout)
            assert first["type"] == "palette"
            body = b"[" * 2000 + b"]" * 2000
            proc.stdin.write(struct.pack("<I", len(body)))
            proc.stdin.write(body)
            proc.stdin.flush()
            write_message(proc.stdin, {"type": "hello"})
            deadline = time.monotonic() + 2
            seen = None
            while time.monotonic() < deadline:
                if select_ready(proc.stdout):
                    seen = read_message(proc.stdout)
                    break
                time.sleep(0.05)
            assert seen and seen["type"] == "palette", seen
            assert seen["background"] == "#dfe4c4"
            assert proc.poll() is None
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.wait(timeout=2)
    print("deep json skipped")


def test_font():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        state = root / "state"
        current = state / "current"
        current.mkdir(parents=True)
        theme = current / "theme"
        theme.mkdir()
        (theme / "colors.toml").write_text(
            "\n".join(
                [
                    'background = "#1a1b26"',
                    'foreground = "#a9b1d6"',
                    "",
                ]
            ),
            encoding="utf-8",
        )
        fonts = root / "config" / "fontconfig"
        fonts.mkdir(parents=True)
        family = root / "family"
        family.write_text("Fira Code,Fira Code Retina\n", encoding="utf-8")
        fake = root / "fc-match"
        fake.write_text(f'#!/bin/sh\ncat "{family}"\n', encoding="utf-8")
        fake.chmod(0o755)
        env = os.environ.copy()
        env["OMAREADER_STATE_DIR"] = str(state)
        env["OMAREADER_FONTCONFIG_DIR"] = str(fonts)
        env["OMAREADER_FC_MATCH"] = str(fake)
        proc = subprocess.Popen(
            [str(HOST)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            bufsize=0,
        )
        try:
            first = read_message(proc.stdout)
            assert first["font"] == "Fira Code", first
            assert first["fontFaces"] == [], first

            # omarchy-font-set rewrites fonts.conf. The host reports the new family.
            family.write_text(
                "JetBrainsMono Nerd Font,JetBrainsMono NF\nJetBrainsMono NF Regular\nJetBrainsMonoNF-Regular\n",
                encoding="utf-8",
            )
            (fonts / "fonts.conf").write_text("<fontconfig/>\n", encoding="utf-8")
            deadline = time.monotonic() + 3
            seen = first
            while time.monotonic() < deadline:
                if select_ready(proc.stdout):
                    seen = read_message(proc.stdout)
                    if seen.get("font") == "JetBrainsMono Nerd Font":
                        break
                else:
                    time.sleep(0.05)
            assert seen.get("font") == "JetBrainsMono Nerd Font", seen
            assert seen.get("fontFaces") == [
                "JetBrainsMono NF Regular",
                "JetBrainsMonoNF-Regular",
            ], seen
        finally:
            proc.kill()
            proc.wait(timeout=2)
    print("font published")


def test_hues():
    with tempfile.TemporaryDirectory() as tmp:
        state = Path(tmp) / "state"
        theme = state / "current" / "theme"
        theme.mkdir(parents=True)
        (theme / "colors.toml").write_text(
            "\n".join(
                [
                    'background = "#1a1b26"',
                    'foreground = "#a9b1d6"',
                    'red = "#F7768E"',
                    'color2 = "#9ece6a"',
                    'blue = "not a color"',
                    'color4 = "#7aa2f7"',
                    'magenta = "#f7768e"',
                    "",
                ]
            ),
            encoding="utf-8",
        )
        env = os.environ.copy()
        env["OMAREADER_STATE_DIR"] = str(state)
        proc = subprocess.Popen(
            [str(HOST)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            bufsize=0,
        )
        try:
            first = read_message(proc.stdout)
            # Named colors first, ANSI slots as the fallback, no repeats.
            assert first["hues"] == ["#f7768e", "#9ece6a", "#7aa2f7"], first
        finally:
            proc.kill()
            proc.wait(timeout=2)
    print("theme hues published")


def test_current_created_after_start():
    with tempfile.TemporaryDirectory() as tmp:
        state = Path(tmp) / "omarchy"
        state.mkdir()
        env = os.environ.copy()
        env["OMAREADER_STATE_DIR"] = str(state)
        proc = subprocess.Popen(
            [str(HOST)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            bufsize=0,
        )
        try:
            first = read_message(proc.stdout)
            assert first["type"] == "error", first
            current = state / "current"
            current.mkdir()
            write_theme(current, "nord", "#2e3440", "#eceff4", "dark")

            deadline = time.monotonic() + 3
            seen = first
            while time.monotonic() < deadline:
                if select_ready(proc.stdout):
                    seen = read_message(proc.stdout)
                    if seen.get("type") == "palette":
                        break
                else:
                    time.sleep(0.05)
            assert seen["type"] == "palette", seen
            assert seen["theme"] == "nord", seen
            assert seen["background"] == "#2e3440", seen
        finally:
            proc.kill()
            proc.wait(timeout=2)
    print("missing current dir watched")


def main():
    test_dump_matches_live_theme()
    test_swap_pushes_a_new_palette()
    test_stdin_close_exits()
    test_invalid_utf8_still_answers_hello()
    test_transient_missing_theme()
    test_oversized_theme_file_is_rejected()
    test_theme_name_is_truncated()
    test_deep_json_still_answers_hello()
    test_font()
    test_hues()
    test_current_created_after_start()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"FAIL {error}", file=sys.stderr)
        raise
