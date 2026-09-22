"""EroPdf - a local PDF page scrambler / unscrambler.

Run it, drop PDFs (or images) in, shove the pages around, export a new PDF.
Everything happens on this machine; nothing leaves it.
"""

from __future__ import annotations

import atexit
import shutil
import socket
import tempfile
import threading
import time
import uuid
import webbrowser
from dataclasses import asdict, dataclass
from pathlib import Path

import pymupdf
from flask import Flask, Response, abort, jsonify, request, send_file
from werkzeug.exceptions import HTTPException

APP_ROOT = Path(__file__).resolve().parent
WORKSPACE = Path(tempfile.gettempdir()) / "eropdf-workspace"
STALE_AFTER = 12 * 3600          # leftovers from older runs get pruned at startup
THUMB_MAX_PX = 520               # longest thumbnail edge
MAX_UPLOAD = 1024 * 1024 * 1024  # 1 GiB per request

IMAGE_TYPES = {
    ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp",
    ".bmp": "bmp", ".gif": "gif", ".tif": "tiff", ".tiff": "tiff",
    ".jp2": "jpx", ".jpx": "jpx", ".pnm": "pnm", ".pgm": "pnm",
    ".ppm": "pnm", ".pbm": "pnm", ".svg": "svg",
}


@dataclass
class Page:
    """One sliced-off page, living as its own little PDF on disk."""

    id: str
    label: str      # the file it came from
    source: str     # per-upload id, used for colour coding in the UI
    origin: int     # 1-based page number inside that file
    seq: int        # ingest order, i.e. the "unscrambled" order
    width: float
    height: float

    def as_json(self) -> dict:
        return asdict(self)


class Session:
    """A workspace of sliced pages for one browser tab."""

    def __init__(self) -> None:
        self.id = uuid.uuid4().hex
        self.dir = WORKSPACE / self.id
        self.pages_dir = self.dir / "pages"
        self.thumbs_dir = self.dir / "thumbs"
        self.pages_dir.mkdir(parents=True, exist_ok=True)
        self.thumbs_dir.mkdir(parents=True, exist_ok=True)
        self.pages: dict[str, Page] = {}
        self.lock = threading.Lock()
        self._seq = 0

    # -- ingest ---------------------------------------------------------

    def ingest(self, filename: str, data: bytes) -> list[Page]:
        """Slice one uploaded file into single-page PDFs plus thumbnails."""
        doc = _open_as_pdf(filename, data)
        source = uuid.uuid4().hex[:8]
        added: list[Page] = []
        try:
            for index in range(doc.page_count):
                page = doc[index]
                pid = uuid.uuid4().hex[:12]

                sliver = pymupdf.open()
                sliver.insert_pdf(doc, from_page=index, to_page=index, annots=True)
                sliver.save(self.pages_dir / f"{pid}.pdf", garbage=4, deflate=True)
                sliver.close()

                self._write_thumb(page, self.thumbs_dir / f"{pid}.png")

                rect = page.rect
                with self.lock:
                    self._seq += 1
                    meta = Page(
                        id=pid, label=filename, source=source, origin=index + 1,
                        seq=self._seq,
                        width=round(rect.width, 2), height=round(rect.height, 2),
                    )
                    self.pages[pid] = meta
                added.append(meta)
        finally:
            doc.close()
        return added

    @staticmethod
    def _write_thumb(page: pymupdf.Page, dest: Path) -> None:
        longest = max(page.rect.width, page.rect.height) or 1
        zoom = min(2.0, THUMB_MAX_PX / longest)
        pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
        pix.save(dest)

    # -- edits ----------------------------------------------------------

    def duplicate(self, pid: str) -> Page:
        original = self.require(pid)
        copy_id = uuid.uuid4().hex[:12]
        shutil.copyfile(self.pages_dir / f"{pid}.pdf", self.pages_dir / f"{copy_id}.pdf")
        shutil.copyfile(self.thumbs_dir / f"{pid}.png", self.thumbs_dir / f"{copy_id}.png")
        with self.lock:
            self._seq += 1
            clone = Page(
                id=copy_id, label=original.label, source=original.source,
                origin=original.origin, seq=self._seq,
                width=original.width, height=original.height,
            )
            self.pages[copy_id] = clone
        return clone

    def require(self, pid: str) -> Page:
        page = self.pages.get(pid)
        if page is None:
            abort(404, f"unknown page {pid}")
        return page

    # -- output ---------------------------------------------------------

    def export(self, order: list[dict]) -> bytes:
        out = pymupdf.open()
        try:
            for item in order:
                page = self.require(str(item.get("id", "")))
                with pymupdf.open(self.pages_dir / f"{page.id}.pdf") as src:
                    out.insert_pdf(src, annots=True)
                turn = int(item.get("rotation", 0)) % 360
                if turn:
                    tail = out[-1]
                    tail.set_rotation((tail.rotation + turn) % 360)
            if out.page_count == 0:
                abort(400, "nothing to export")
            return out.tobytes(garbage=4, deflate=True)
        finally:
            out.close()

    def destroy(self) -> None:
        shutil.rmtree(self.dir, ignore_errors=True)


def _open_as_pdf(filename: str, data: bytes) -> pymupdf.Document:
    """Return a PDF Document for a PDF, or for an image wrapped into one."""
    if not data:
        abort(400, f"{filename} is empty")
    suffix = Path(filename).suffix.lower()

    if suffix != ".pdf":
        filetype = IMAGE_TYPES.get(suffix)
        if filetype is None and not data.startswith(b"%PDF"):
            abort(400, f"{filename}: unsupported file type")
        if filetype is not None:
            try:
                with pymupdf.open(stream=data, filetype=filetype) as image:
                    data = image.convert_to_pdf()
            except Exception:
                abort(400, f"{filename}: could not read that image")

    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
    except Exception:
        abort(400, f"{filename}: could not read that PDF")

    if doc.needs_pass and not doc.authenticate(""):
        doc.close()
        abort(400, f"{filename} is password protected")
    if doc.page_count == 0:
        doc.close()
        abort(400, f"{filename} has no pages")
    return doc


# ----------------------------------------------------------------------
# web app
# ----------------------------------------------------------------------

app = Flask(__name__, static_folder=str(APP_ROOT / "static"), static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD

SESSIONS: dict[str, Session] = {}


def session_for(sid: str) -> Session:
    session = SESSIONS.get(sid)
    if session is None:
        abort(410, "this workspace expired - reload the page")
    return session


@app.get("/")
def index() -> Response:
    response = send_file(APP_ROOT / "static" / "index.html")
    response.headers["Cache-Control"] = "no-store"
    return response


@app.post("/api/session")
def new_session():
    session = Session()
    SESSIONS[session.id] = session
    return jsonify(session=session.id)


@app.post("/api/session/<sid>/files")
def add_files(sid: str):
    session = session_for(sid)
    uploads = request.files.getlist("files")
    if not uploads:
        abort(400, "no files in request")
    added: list[dict] = []
    for upload in uploads:
        name = Path(upload.filename or "untitled").name
        added.extend(page.as_json() for page in session.ingest(name, upload.read()))
    return jsonify(pages=added)


@app.get("/api/session/<sid>/thumb/<pid>")
def thumb(sid: str, pid: str):
    session = session_for(sid)
    session.require(pid)
    # read it out rather than send_file: an open handle would pin the temp
    # file and stop the workspace being cleaned up on Windows.
    blob = (session.thumbs_dir / f"{pid}.png").read_bytes()
    return Response(blob, mimetype="image/png",
                    headers={"Cache-Control": "private, max-age=86400"})


@app.post("/api/session/<sid>/duplicate")
def duplicate(sid: str):
    session = session_for(sid)
    ids = (request.get_json(silent=True) or {}).get("ids") or []
    return jsonify(pages=[session.duplicate(str(pid)).as_json() for pid in ids])


@app.post("/api/session/<sid>/export")
def export(sid: str):
    session = session_for(sid)
    body = request.get_json(silent=True) or {}
    order = body.get("order") or []
    if not isinstance(order, list) or not order:
        abort(400, "nothing to export")
    name = Path(str(body.get("name") or "eropdf-remix.pdf")).name
    if not name.lower().endswith(".pdf"):
        name += ".pdf"
    blob = session.export(order)
    return Response(
        blob,
        mimetype="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{name}"',
            "Content-Length": str(len(blob)),
        },
    )


@app.errorhandler(HTTPException)
def as_json_error(err: HTTPException):
    """The UI only ever reads JSON, so never hand it Flask's HTML error pages."""
    message = "that file is too large" if err.code == 413 else err.description
    return jsonify(error=message), err.code or 500


@app.errorhandler(Exception)
def unexpected(err: Exception):
    app.logger.exception("unexpected failure")
    return jsonify(error=f"something went wrong: {err}"), 500


# ----------------------------------------------------------------------
# lifecycle
# ----------------------------------------------------------------------

def prune_stale_workspaces() -> None:
    """Drop leftovers from previous runs - only ever inside our own temp dir."""
    if not WORKSPACE.exists():
        return
    cutoff = time.time() - STALE_AFTER
    for child in WORKSPACE.iterdir():
        try:
            if child.is_dir() and child.stat().st_mtime < cutoff:
                shutil.rmtree(child, ignore_errors=True)
        except OSError:
            pass


@atexit.register
def cleanup() -> None:
    for session in list(SESSIONS.values()):
        session.destroy()


def free_port(preferred: int = 5173) -> int:
    for port in (preferred, 0):
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
                return probe.getsockname()[1]
            except OSError:
                continue
    return preferred


def main() -> None:
    WORKSPACE.mkdir(parents=True, exist_ok=True)
    prune_stale_workspaces()
    port = free_port()
    url = f"http://127.0.0.1:{port}/"
    print(f"\n  EroPdf  ->  {url}\n  (ctrl-c to stop)\n")
    threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)


if __name__ == "__main__":
    main()
