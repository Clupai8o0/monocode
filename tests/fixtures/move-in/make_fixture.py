#!/usr/bin/env python3
"""Create tests/fixtures/move-in/Library with deterministic fake legacy app data."""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LIBRARY = ROOT / "Library"

ALPHA = "/tmp/movein-fixture/alpha"
BETA = "/tmp/movein-fixture/beta"

S_ALPHA_1 = "a1000001-0001-4001-8001-000000000001"
S_ALPHA_2 = "a1000001-0001-4001-8001-000000000002"
S_BETA_1 = "b1000001-0001-4001-8001-000000000001"
S_RUNNING = "b1000001-0001-4001-8001-000000000002"
S_MONO = "c1000001-0001-4001-8001-000000000001"
NOTE_ID = "e1000001-0001-4001-8001-000000000001"
MONO_UUID = "d1000001-0001-4001-8001-000000000001"

T0 = 1_700_000_000_000
T1 = T0 + 60_000
T2 = T0 + 120_000
T3 = T0 + 180_000
T4 = T0 + 240_000


def user_block(block_id: str, text: str) -> dict:
    return {"id": block_id, "role": "user", "text": text}


def assistant_block(block_id: str, text: str) -> dict:
    return {"id": block_id, "role": "assistant", "text": text}


def blocks_user_assistant() -> str:
    return json.dumps(
        [
            user_block("blk-user-1", "Fixture user message"),
            assistant_block("blk-asst-1", "Fixture assistant reply"),
        ],
        separators=(",", ":"),
    )


def ddl_main_db(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE sessions(
          id TEXT PRIMARY KEY,
          cwd TEXT NOT NULL,
          harness TEXT NOT NULL,
          model TEXT,
          model_settings TEXT,
          runtime_mode TEXT,
          title TEXT,
          provider_session_id TEXT,
          blocks_json TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          branch TEXT,
          context_used INTEGER,
          context_window INTEGER,
          archived INTEGER NOT NULL DEFAULT 0,
          worktree_cwd TEXT,
          has_user_message INTEGER NOT NULL DEFAULT 0,
          pinned INTEGER NOT NULL DEFAULT 0,
          linked_work_item_json TEXT,
          provider_account_id TEXT,
          worktree_removed INTEGER NOT NULL DEFAULT 0,
          is_draft INTEGER NOT NULL DEFAULT 0,
          automation_id TEXT,
          queued_messages_json TEXT,
          queue_status TEXT,
          inbox_ask TEXT,
          sidebar_hidden INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE in_flight_sessions(
          session_id TEXT PRIMARY KEY,
          cwd TEXT NOT NULL,
          sort_index INTEGER NOT NULL
        );
        CREATE TABLE workspace_snapshot(
          id INTEGER PRIMARY KEY,
          snapshot_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE notes(
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          tags_json TEXT NOT NULL DEFAULT '[]',
          source_session_id TEXT,
          source_cwd TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          slug_pending INTEGER NOT NULL DEFAULT 0,
          content_kind TEXT NOT NULL DEFAULT 'note',
          artifact_kind TEXT
        );
        CREATE TABLE mono_transcripts(session_id TEXT PRIMARY KEY);
        CREATE TABLE mono_turns(
          session_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          PRIMARY KEY(session_id, seq)
        );
        CREATE TABLE mono_blocks(
          session_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          block_id TEXT NOT NULL,
          block_json TEXT NOT NULL,
          search_text TEXT NOT NULL,
          is_user INTEGER NOT NULL,
          is_draft INTEGER NOT NULL,
          PRIMARY KEY(session_id, seq)
        );
        """
    )


def insert_sessions(conn: sqlite3.Connection) -> None:
    blocks = blocks_user_assistant()
    rows = [
        (S_ALPHA_1, ALPHA, "Fixture alpha one", T0, T1, None, 1),
        (S_ALPHA_2, ALPHA, "Fixture alpha two", T1, T2, None, 1),
        (S_BETA_1, BETA, "Fixture beta one", T2, T3, None, 1),
        (S_RUNNING, BETA, "Fixture running one", T3, T4, "active", 1),
        (S_MONO, ALPHA, "Mono Fixture chat", T4, T4 + 1000, None, 1),
    ]
    for sid, cwd, title, created, updated, queue_status, has_user in rows:
        conn.execute(
            """
            INSERT INTO sessions (
              id, cwd, harness, model, model_settings, runtime_mode, title,
              provider_session_id, blocks_json, created_at, updated_at,
              has_user_message, queue_status
            ) VALUES (?, ?, 'claude', 'claude:sonnet-5', NULL, 'supervised', ?,
              NULL, ?, ?, ?, ?, ?)
            """,
            (sid, cwd, title, blocks, created, updated, has_user, queue_status),
        )
    conn.execute(
        "INSERT INTO in_flight_sessions(session_id, cwd, sort_index) VALUES (?, ?, 0)",
        (S_RUNNING, BETA),
    )
    conn.execute(
        "INSERT INTO workspace_snapshot(id, snapshot_json, updated_at) VALUES (1, ?, ?)",
        ("{}", T0),
    )
    conn.execute(
        """
        INSERT INTO notes(
          id, slug, title, body, tags_json, source_session_id, source_cwd,
          created_at, updated_at
        ) VALUES (?, 'fixture-note', 'Fixture note', 'Fake body', '[]', ?, ?, ?, ?)
        """,
        (NOTE_ID, S_ALPHA_1, ALPHA, T0, T1),
    )
    conn.execute(
        "INSERT INTO mono_transcripts(session_id) VALUES (?)", (S_MONO,)
    )
    mono_user = json.dumps(
        user_block("mono-blk-u", "Mono fixture user"), separators=(",", ":")
    )
    mono_asst = json.dumps(
        assistant_block("mono-blk-a", "Mono fixture assistant"),
        separators=(",", ":"),
    )
    conn.execute(
        "INSERT INTO mono_turns(session_id, seq) VALUES (?, 1), (?, 2)",
        (S_MONO, S_MONO),
    )
    conn.executemany(
        """
        INSERT INTO mono_blocks(
          session_id, seq, block_id, block_json, search_text, is_user, is_draft
        ) VALUES (?, ?, ?, ?, ?, ?, 0)
        """,
        [
            (S_MONO, 1, "mono-blk-u", mono_user, "Mono fixture user", 1),
            (S_MONO, 2, "mono-blk-a", mono_asst, "Mono fixture assistant", 0),
        ],
    )


def build_main_db(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    conn = sqlite3.connect(path)
    try:
        ddl_main_db(conn)
        insert_sessions(conn)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.commit()
        conn.execute("PRAGMA wal_checkpoint(FULL)")
        conn.commit()
    finally:
        conn.close()
    for suffix in ("-wal", "-shm"):
        extra = Path(str(path) + suffix)
        if extra.exists():
            extra.unlink()


def utf16le_value(text: str) -> bytes:
    return text.encode("utf-16-le")


def build_webkit_localstorage(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    conn = sqlite3.connect(path)
    try:
        conn.execute(
            """
            CREATE TABLE ItemTable (
              key TEXT UNIQUE ON CONFLICT REPLACE,
              value BLOB NOT NULL ON CONFLICT FAIL
            )
            """
        )
        entries = {
            "monocode.recentProjects": json.dumps(
                [
                    {"path": ALPHA, "openedAt": T2},
                    {"path": BETA, "openedAt": T3},
                ],
                separators=(",", ":"),
            ),
            "monocode.projectRailOrder": json.dumps([ALPHA, BETA], separators=(",", ":")),
            "monocode.sessionFolders": json.dumps(
                {
                    ALPHA: [
                        {
                            "id": "f1",
                            "name": "Fixture folder",
                            "sessionIds": [S_ALPHA_1],
                            "collapsed": False,
                        }
                    ]
                },
                separators=(",", ":"),
            ),
            "monocode:mono-roster": json.dumps(
                [
                    {
                        "id": MONO_UUID,
                        "sessionId": S_MONO,
                        "name": "Fixture Mono",
                        "mascot": "fox",
                        "color": "#888888",
                        "projects": [ALPHA],
                    }
                ],
                separators=(",", ":"),
            ),
            "monocode.providerAccounts.v1": json.dumps(
                {
                    "claude": [
                        {
                            "id": "account-fixture1",
                            "provider": "claude",
                            "label": "Fixture Claude",
                        }
                    ],
                    "codex": [
                        {
                            "id": "account-fixture2",
                            "provider": "codex",
                            "label": "Fixture Codex",
                        }
                    ],
                },
                separators=(",", ":"),
            ),
            "monocode.uiScale": "1.1",
            "monocode.lastModel": json.dumps(
                {"harness": "claude", "model": "claude:sonnet-5"},
                separators=(",", ":"),
            ),
            "monocode.fork.games.best": "{}",
            "monocode.usageSnapshot.v1:claude%3Adefault": "{}",
            "monocode:fork-code-leetcode-account": json.dumps(
                {"username": "fixture"}, separators=(",", ":")
            ),
        }
        for key, value in entries.items():
            conn.execute(
                "INSERT INTO ItemTable(key, value) VALUES (?, ?)",
                (key, utf16le_value(value)),
            )
        conn.commit()
    finally:
        conn.close()


def write_origin_file(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = (
        b"\x05\x00\x00\x00\x01tauri\x09\x00\x00\x00\x01localhost\x00"
        b"\x05\x00\x00\x00\x01tauri\x09\x00\x00\x00\x01localhost\x00"
    )
    path.write_bytes(payload)


def build_monos_tree(base: Path) -> None:
    mono_dir = base / "monos" / MONO_UUID
    mono_dir.mkdir(parents=True, exist_ok=True)
    (mono_dir / "mono.json").write_text(
        json.dumps({"name": "Fixture Mono"}, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    (base / "project-logos" / "alpha.png").parent.mkdir(parents=True, exist_ok=True)
    (base / "project-logos" / "alpha.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00")
    (base / "handoffs" / "abc.md").parent.mkdir(parents=True, exist_ok=True)
    (base / "handoffs" / "abc.md").write_text("# Fixture handoff\n", encoding="utf-8")
    (base / "relay-written.json").write_text(
        json.dumps({"files": []}, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    fork_db = base / "fork-workspaces.db"
    if fork_db.exists():
        fork_db.unlink()
    conn = sqlite3.connect(fork_db)
    try:
        conn.execute(
            "CREATE TABLE fork_workspaces(id TEXT PRIMARY KEY, cwd TEXT NOT NULL)"
        )
        conn.execute(
            "INSERT INTO fork_workspaces(id, cwd) VALUES ('fw-fixture', ?)",
            (ALPHA,),
        )
        conn.commit()
    finally:
        conn.close()
    (base / "fork-mcp-endpoint").write_text("127.0.0.1:0\n", encoding="utf-8")
    (base / ".window-state.json").write_text("{}\n", encoding="utf-8")
    (base / "remote-machines.json").write_text("[]\n", encoding="utf-8")
    codex = base / "codex-monos" / "default"
    codex.mkdir(parents=True, exist_ok=True)
    (codex / "config.toml").write_text("# fixture config\n", encoding="utf-8")
    (codex / "auth.json").write_text("FAKE-NOT-A-TOKEN\n", encoding="utf-8")
    skills_link = codex / "skills"
    if skills_link.exists() or skills_link.is_symlink():
        skills_link.unlink()
    os.symlink("../../nowhere-skills", skills_link)


def build_provider_accounts(base: Path) -> None:
    accounts = base / "provider-accounts"
    for provider, account_id, target in (
        ("claude", "account-fixture1", "/tmp/movein-fixture/claude-home"),
        ("codex", "account-fixture2", "/tmp/movein-fixture/codex-home"),
    ):
        link = accounts / provider / account_id
        link.parent.mkdir(parents=True, exist_ok=True)
        if link.exists() or link.is_symlink():
            link.unlink()
        os.symlink(target, link)


def main() -> int:
    if LIBRARY.exists():
        shutil.rmtree(LIBRARY)

    app_support = LIBRARY / "Application Support" / "com.monocode.desktop"
    build_main_db(app_support / "monocode.db")
    build_monos_tree(app_support)
    build_provider_accounts(app_support)

    webkit = (
        LIBRARY
        / "WebKit"
        / "com.monocode.desktop"
        / "WebsiteData"
        / "Default"
        / "salt1"
        / "salt1"
    )
    write_origin_file(webkit / "origin")
    build_webkit_localstorage(webkit / "LocalStorage" / "localstorage.sqlite3")

    print(f"Wrote fixture under {LIBRARY}")
    return 0


if __name__ == "__main__":
    sys.exit(main())