#!/usr/bin/env python3
"""
Folio Reader Local Sync Server
Serves the web app AND provides a shared SQLite + file storage API so any phone,
tablet, or computer on your local network shares the exact same library, PDFs,
reading progress, highlights, notes, and settings.
"""
import http.server
import json
import pathlib
import re
import sqlite3
import sys
import threading
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
FILES_DIR = DATA_DIR / "files"
DB_PATH = DATA_DIR / "library.db"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 5555

SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,100}$")
DB_LOCK = threading.Lock()


def init_storage():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    FILES_DIR.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS books (
                id TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS progress (
                book_id TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                last_read_at INTEGER NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS notes (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                created_at INTEGER NOT NULL
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_notes_book ON notes(book_id)")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                payload TEXT NOT NULL
            )
            """
        )
        conn.commit()


def db_connect():
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    return conn


def safe_id(raw: str) -> str:
    decoded = urllib.parse.unquote(raw or "").strip()
    if not SAFE_ID_RE.match(decoded) or ".." in decoded or "/" in decoded or "\\" in decoded:
        raise ValueError("Invalid identifier")
    return decoded


class FolioSyncHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def _send_json(self, status: int, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self) -> bytes:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return b""
        return self.rfile.read(length)

    def _read_json(self):
        raw = self._read_body()
        return json.loads(raw.decode("utf-8")) if raw else {}

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        # Never expose raw internal database folder via static GET
        if path == "/data" or path.startswith("/data/"):
            self._send_json(403, {"error": "Forbidden"})
            return

        if path.startswith("/api/"):
            self._handle_api_get(path, parsed.query)
            return

        super().do_GET()

    def do_PUT(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path.startswith("/api/"):
            self._handle_api_put(parsed.path)
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path.startswith("/api/"):
            self._handle_api_put(parsed.path)
            return
        self._send_json(404, {"error": "Not found"})

    def do_DELETE(self):
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path.startswith("/api/"):
            self._handle_api_delete(parsed.path)
            return
        self._send_json(404, {"error": "Not found"})

    def _handle_api_get(self, path: str, query_str: str):
        try:
            if path == "/api/health":
                self._send_json(200, {"ok": True, "mode": "shared-sqlite"})
                return

            if path == "/api/books":
                with DB_LOCK, db_connect() as conn:
                    rows = conn.execute("SELECT payload FROM books ORDER BY updated_at DESC").fetchall()
                self._send_json(200, [json.loads(r["payload"]) for r in rows])
                return

            if path.startswith("/api/books/"):
                book_id = safe_id(path[len("/api/books/"):])
                with DB_LOCK, db_connect() as conn:
                    row = conn.execute("SELECT payload FROM books WHERE id = ?", (book_id,)).fetchone()
                if not row:
                    self._send_json(404, {"error": "Book not found"})
                    return
                self._send_json(200, json.loads(row["payload"]))
                return

            if path == "/api/progress":
                with DB_LOCK, db_connect() as conn:
                    rows = conn.execute("SELECT book_id, payload FROM progress").fetchall()
                self._send_json(200, {r["book_id"]: json.loads(r["payload"]) for r in rows})
                return

            if path.startswith("/api/progress/"):
                book_id = safe_id(path[len("/api/progress/"):])
                with DB_LOCK, db_connect() as conn:
                    row = conn.execute("SELECT payload FROM progress WHERE book_id = ?", (book_id,)).fetchone()
                self._send_json(200, json.loads(row["payload"]) if row else None)
                return

            if path == "/api/notes":
                qs = urllib.parse.parse_qs(query_str)
                book_id = qs.get("bookId", [None])[0]
                with DB_LOCK, db_connect() as conn:
                    if book_id:
                        rows = conn.execute(
                            "SELECT payload FROM notes WHERE book_id = ? ORDER BY created_at DESC",
                            (safe_id(book_id),),
                        ).fetchall()
                    else:
                        rows = conn.execute("SELECT payload FROM notes ORDER BY created_at DESC").fetchall()
                self._send_json(200, [json.loads(r["payload"]) for r in rows])
                return

            if path.startswith("/api/meta/"):
                key = safe_id(path[len("/api/meta/"):])
                with DB_LOCK, db_connect() as conn:
                    row = conn.execute("SELECT payload FROM meta WHERE key = ?", (key,)).fetchone()
                self._send_json(200, {"value": json.loads(row["payload"]) if row else None})
                return

            if path.startswith("/api/files/"):
                book_id = safe_id(path[len("/api/files/"):])
                file_path = FILES_DIR / f"{book_id}.pdf"
                if not file_path.exists():
                    self._send_json(404, {"error": "File not found"})
                    return
                data = file_path.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            self._send_json(404, {"error": "Unknown API endpoint"})
        except ValueError as err:
            self._send_json(400, {"error": str(err)})
        except Exception as err:
            self._send_json(500, {"error": str(err)})

    def _handle_api_put(self, path: str):
        try:
            if path.startswith("/api/books/"):
                book_id = safe_id(path[len("/api/books/"):])
                book = self._read_json()
                book["id"] = book_id
                updated_at = int(book.get("updatedAt") or 0)
                with DB_LOCK, db_connect() as conn:
                    conn.execute(
                        "INSERT OR REPLACE INTO books (id, payload, updated_at) VALUES (?, ?, ?)",
                        (book_id, json.dumps(book, ensure_ascii=False), updated_at),
                    )
                    conn.commit()
                self._send_json(200, book)
                return

            if path.startswith("/api/progress/"):
                book_id = safe_id(path[len("/api/progress/"):])
                prog = self._read_json()
                prog["bookId"] = book_id
                last_read_at = int(prog.get("lastReadAt") or 0)
                with DB_LOCK, db_connect() as conn:
                    conn.execute(
                        "INSERT OR REPLACE INTO progress (book_id, payload, last_read_at) VALUES (?, ?, ?)",
                        (book_id, json.dumps(prog, ensure_ascii=False), last_read_at),
                    )
                    conn.commit()
                self._send_json(200, prog)
                return

            if path.startswith("/api/notes/"):
                note_id = safe_id(path[len("/api/notes/"):])
                note = self._read_json()
                note["id"] = note_id
                book_id = safe_id(note.get("bookId", ""))
                created_at = int(note.get("createdAt") or 0)
                with DB_LOCK, db_connect() as conn:
                    conn.execute(
                        "INSERT OR REPLACE INTO notes (id, book_id, payload, created_at) VALUES (?, ?, ?, ?)",
                        (note_id, book_id, json.dumps(note, ensure_ascii=False), created_at),
                    )
                    conn.commit()
                self._send_json(200, note)
                return

            if path.startswith("/api/meta/"):
                key = safe_id(path[len("/api/meta/"):])
                body = self._read_json()
                val = body.get("value")
                with DB_LOCK, db_connect() as conn:
                    conn.execute(
                        "INSERT OR REPLACE INTO meta (key, payload) VALUES (?, ?)",
                        (key, json.dumps(val, ensure_ascii=False)),
                    )
                    conn.commit()
                self._send_json(200, {"ok": True})
                return

            if path.startswith("/api/files/"):
                book_id = safe_id(path[len("/api/files/"):])
                raw = self._read_body()
                if not raw:
                    self._send_json(400, {"error": "Empty file body"})
                    return
                tmp_path = FILES_DIR / f"{book_id}.pdf.tmp"
                final_path = FILES_DIR / f"{book_id}.pdf"
                tmp_path.write_bytes(raw)
                tmp_path.replace(final_path)
                self._send_json(200, {"ok": True, "bytes": len(raw)})
                return

            self._send_json(404, {"error": "Unknown API endpoint"})
        except ValueError as err:
            self._send_json(400, {"error": str(err)})
        except Exception as err:
            self._send_json(500, {"error": str(err)})

    def _handle_api_delete(self, path: str):
        try:
            if path.startswith("/api/books/"):
                book_id = safe_id(path[len("/api/books/"):])
                with DB_LOCK, db_connect() as conn:
                    conn.execute("DELETE FROM books WHERE id = ?", (book_id,))
                    conn.execute("DELETE FROM progress WHERE book_id = ?", (book_id,))
                    conn.execute("DELETE FROM notes WHERE book_id = ?", (book_id,))
                    conn.commit()
                file_path = FILES_DIR / f"{book_id}.pdf"
                if file_path.exists():
                    file_path.unlink()
                self._send_json(200, {"ok": True})
                return

            if path.startswith("/api/notes/"):
                note_id = safe_id(path[len("/api/notes/"):])
                with DB_LOCK, db_connect() as conn:
                    conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
                    conn.commit()
                self._send_json(200, {"ok": True})
                return

            self._send_json(404, {"error": "Unknown API endpoint"})
        except ValueError as err:
            self._send_json(400, {"error": str(err)})
        except Exception as err:
            self._send_json(500, {"error": str(err)})


class ReusableThreadingHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    init_storage()
    with ReusableThreadingHTTPServer(("0.0.0.0", PORT), FolioSyncHandler) as httpd:
        print(
            f"Folio Reader Sync Server running at http://localhost:{PORT} (shared SQLite: {DB_PATH})",
            flush=True,
        )
        httpd.serve_forever()
