#!/usr/bin/env python3
"""Build studio.html — Plock with the Claude adapter, behind a password.

The public plock.html never loads the Claude adapter. studio.html is the same
page with the adapter switched on, stored encrypted: the browser asks for the
password, derives a key (PBKDF2-SHA256, 600k rounds), decrypts the page
(AES-256-GCM) and shows it. "Remember on this device" keeps the derived key in
localStorage (studio.html?logout forgets it).

What the password protects: the studio page itself. The JavaScript files,
including ar-bridge.js, are public like the rest of the repo, and the adapter
only ever talks to an MCP server on the visitor's own computer — so this keeps
the feature out of sight rather than secret.

Run it again whenever plock.html changes (script version bumps live there);
changes to the .js files need no rebuild. Commit the resulting studio.html.

    conda run --no-capture-output -n claude python tools/build_studio.py

The password lives in .studio-password in the repo root (git-ignored, mode
600). The first build generates a strong random one there; later builds reuse
it, so a rebuild needs no input. A rebuild with the same password also keeps
the salt of the page already built, hence the same key: browsers that chose
"Remember on this device" stay unlocked. Options:
    --new-password   generate a fresh random password (old remembered logins stop working)
    --set-password   type your own at the prompt (saved to .studio-password)
PLOCK_STUDIO_PASSWORD in the environment overrides everything (tests).
"""

from __future__ import annotations

import base64
import argparse
import getpass
import hashlib
import json
import os
import re
import secrets
import sys
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ITERATIONS = 600_000
ROOT = Path(__file__).resolve().parent.parent
PASSWORD_FILE = ROOT / ".studio-password"

GATE = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>Plock studio</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cstyle%3Esvg%7Bcolor:%23e05a00%7D%3C/style%3E%3Cpath d='M10.5 14.5V10.5a5.5 5.5 0 0 1 11 0V14.5' fill='none' stroke='currentColor' stroke-width='3'/%3E%3Cpath d='M9 14h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3ZM13.6 17.2h3.4a3.1 3.1 0 0 1 0 6.2h-0.9V26.2h-2.5Z' fill='currentColor' fill-rule='evenodd'/%3E%3C/svg%3E">
  <style>
    body { background: #111; color: #ddd; font-family: 'Courier New', monospace; font-size: 13px;
           display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    form { border: 1px solid #2a2a2a; background: #161616; padding: 22px 26px; min-width: 260px; }
    h1 { color: #e05a00; font-size: 1.3em; letter-spacing: 3px; margin: 0 0 14px; }
    input[type=password] { width: 100%; box-sizing: border-box; background: #1c1c1c; color: #ddd;
           border: 1px solid #3a3a3a; padding: 7px 8px; font: inherit; margin-bottom: 10px; }
    label { display: block; color: #888; margin-bottom: 12px; }
    button { background: #1c1c1c; color: #ddd; border: 1px solid #3a3a3a; padding: 6px 16px;
           font: inherit; letter-spacing: 1px; cursor: pointer; }
    button:hover { border-color: #e05a00; color: #e05a00; }
    #msg { color: #d9534f; min-height: 1.2em; margin-top: 10px; }
  </style>
</head>
<body>
  <form id="gate" hidden>
    <h1>PLOCK STUDIO</h1>
    <input type="password" id="pw" placeholder="Password" autocomplete="current-password" autofocus>
    <label><input type="checkbox" id="remember" checked> Remember on this device</label>
    <button type="submit">Unlock</button>
    <div id="msg"></div>
  </form>
  <script>
  (function () {
    'use strict';
    var P = __PAYLOAD__;
    var LS = 'plock.studio.key';
    function b64(s) { return Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }); }
    function tob64(u8) { var s = ''; for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); }
    async function derive(pw) {
      var base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
      var bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64(P.salt), iterations: P.iter }, base, 256);
      return new Uint8Array(bits);
    }
    async function unlock(raw) {
      var key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
      var pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(P.iv) }, key, b64(P.ct));
      return new TextDecoder().decode(pt);
    }
    // Replace the whole document — only once this gate page has finished
    // loading; writing while it still parses would nest the app inside it.
    function show(html) {
      function go() { document.open(); document.write(html); document.close(); }
      if (document.readyState === 'complete') go();
      else window.addEventListener('load', go, { once: true });
    }
    var form = document.getElementById('gate'), msg = document.getElementById('msg');
    (async function () {
      if (!window.crypto || !crypto.subtle) { form.hidden = false; msg.textContent = 'Needs https or localhost.'; return; }
      if (/[?&]logout\\b/.test(location.search)) localStorage.removeItem(LS);
      var saved = localStorage.getItem(LS);
      if (saved) {
        try { show(await unlock(b64(saved))); return; } catch (e) { localStorage.removeItem(LS); }
      }
      form.hidden = false;
      document.getElementById('pw').focus();
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        msg.style.color = '#888'; msg.textContent = 'Unlocking…';
        try {
          var raw = await derive(document.getElementById('pw').value);
          var html = await unlock(raw);
          if (document.getElementById('remember').checked) localStorage.setItem(LS, tob64(raw));
          show(html);
        } catch (err) {
          msg.style.color = ''; msg.textContent = 'Wrong password.';
        }
      });
    })();
  })();
  </script>
</body>
</html>
"""


def reuse_salt(page: Path, password: str) -> bytes | None:
    """The salt of the page already built, if this password still opens it.

    The browser remembers the derived key, not the password, so a new salt
    would lock out every remembered device on each rebuild. A different
    password (or iteration count) gets a fresh salt.
    """
    try:
        m = re.search(r"var P = (\{.*?\});", page.read_text(encoding="utf-8"))
        old = json.loads(m.group(1))
        if old["iter"] != ITERATIONS:
            return None
        salt = base64.b64decode(old["salt"])
        key = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS, 32)
        AESGCM(key).decrypt(base64.b64decode(old["iv"]), base64.b64decode(old["ct"]), None)
        return salt
    except Exception:       # no page yet, another password, or not a page this script wrote
        return None


def main() -> int:
    src = (ROOT / "plock.html").read_text(encoding="utf-8")
    marker = "<head>"
    if src.count(marker) != 1:
        print("plock.html: expected exactly one <head>", file=sys.stderr)
        return 1
    # Adapter on; html.studio hides the title and link lines (style.css).
    inner = src.replace(marker, marker + "\n  <script>window.PLOCK_ADAPTER = true; "
                        "document.documentElement.classList.add('studio');</script>", 1)

    ap = argparse.ArgumentParser(description="Build the password-protected studio.html")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--new-password", action="store_true", help="generate a fresh random password")
    g.add_argument("--set-password", action="store_true", help="type your own password")
    args = ap.parse_args()

    password = os.environ.get("PLOCK_STUDIO_PASSWORD")
    save = False                                          # store it in .studio-password
    if not password:
        if args.set_password:
            password = getpass.getpass("Studio password: ")
            if password != getpass.getpass("Again: "):
                print("Passwords differ — nothing written.", file=sys.stderr)
                return 1
            save = True
        elif args.new_password or not PASSWORD_FILE.exists():
            password = secrets.token_urlsafe(15)          # ~120 bits
            save = True
        else:
            password = PASSWORD_FILE.read_text(encoding="utf-8").strip()
    # Checked before anything is saved: a too-short password left in
    # .studio-password would fail this build and every later one.
    if len(password) < 8:
        print("Use at least 8 characters — nothing written.", file=sys.stderr)
        return 1
    if save:
        PASSWORD_FILE.touch(mode=0o600, exist_ok=True)    # private from the start
        PASSWORD_FILE.chmod(0o600)
        PASSWORD_FILE.write_text(password + "\n", encoding="utf-8")
        print(f"Password saved to {PASSWORD_FILE} (git-ignored).")

    out = Path(os.environ.get("PLOCK_STUDIO_OUT", ROOT / "studio.html"))
    salt = reuse_salt(out, password) or secrets.token_bytes(16)
    iv = secrets.token_bytes(12)        # new for every build: one key, never the same nonce twice
    key = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS, 32)
    ct = AESGCM(key).encrypt(iv, inner.encode("utf-8"), None)
    payload = {
        "v": 1, "iter": ITERATIONS,
        "salt": base64.b64encode(salt).decode(),
        "iv": base64.b64encode(iv).decode(),
        "ct": base64.b64encode(ct).decode(),
    }
    out.write_text(GATE.replace("__PAYLOAD__", json.dumps(payload)), encoding="utf-8")
    print(f"Wrote {out} ({out.stat().st_size // 1024} KB). Commit it; rebuild after plock.html changes.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
