# EroPdf

A local, private, and lightning-fast visual PDF page scrambler, unscrambler, and reordering studio.

Drop a multi-page PDF or a batch of images into EroPdf. The engine slices the document into isolated single-page units with instant high-resolution thumbnail previews. Reorganize them visually on an interactive drag-and-drop grid, type exact page numbers to teleport pages, scramble the deck with physics-style animations, unscramble them back to their original sequence, rotate, duplicate, or delete pages, and export a clean, freshly stitched PDF with zero quality loss.

**100% Local & Private:** Runs entirely on `127.0.0.1`. No external servers, no cloud uploads, zero telemetry. When the application closes, temporary sliced working files are cleanly wiped from your disk.

---

## Quickstart

### Option 1: Automatic Setup (Windows)
Double-click **`run.bat`**. 
- On first launch, it automatically creates a Python virtual environment (`.venv`), installs all required dependencies (`flask`, `pymupdf`), and launches the application.
- On subsequent launches, it boots straight into the app.

### Option 2: Manual Setup
Ensure Python 3.10+ is installed on your system:

```bash
# 1. Create a virtual environment
python -m venv .venv

# 2. Activate the virtual environment
# Windows (PowerShell):
.venv\Scripts\Activate.ps1
# Windows (Command Prompt):
.venv\Scripts\activate.bat
# Linux / macOS:
source .venv/bin/activate

# 3. Install dependencies
pip install -r requirements.txt

# 4. Run the server
python app.py
```

Your default browser will automatically open `http://127.0.0.1:5173/` (or the next available free port). To terminate the server, press `Ctrl+C` in your terminal.

---

## Features & Capabilities

| Capability | Description |
|---|---|
| **Multi-Format Ingest** | Drag & drop multi-page PDFs or image files (`PNG`, `JPEG`, `WebP`, `BMP`, `GIF`, `TIFF`, `SVG`). Images are automatically converted into PDF pages. |
| **FLIP Animated Grid** | Smooth 60fps hardware-accelerated transitions powered by the FLIP (First, Last, Invert, Play) animation technique. |
| **Multi-Page Drag & Drop** | Pointer-captured dragging with multi-selection support, dynamic stack counter badges, and real-time gap opening. |
| **Direct Position Jump** | Click any card's page number badge, type a target index (e.g. `14`), and press `Enter` to fly the page to that position with tactile spring feedback. |
| **Scramble Deck** | Shuffles all pages using an in-memory Fisher-Yates algorithm, accompanied by randomized staggered delays and a screen-quake animation. |
| **Instant Unscramble** | Tracks the original ingested sequence metadata (`seq`) and restores original reading order in a single click. |
| **Fine-Grained Selection** | Click to select, `Ctrl+Click` / `Cmd+Click` to toggle individual cards, or `Shift+Click` to select contiguous ranges. |
| **Lossless Export** | Pages are recombined without raster re-encoding or vector degradation using native PyMuPDF stream concatenation. |
| **Deep Undo / Redo** | Up to 120 levels of state snapshots covering ordering, rotations, deletions, and duplications. |
| **Responsive Zoom** | Real-time thumbnail resizing slider (120px to 360px) stored locally in browser settings. |

---

## System Architecture & Workflow

EroPdf uses a client-server architecture designed for maximum speed, minimal memory overhead, and total document fidelity. The frontend handles interactive layout and visual state, while the Flask/PyMuPDF backend performs headless document slicing and binary assembly.

### Architecture Overview

```mermaid
flowchart TD
    subgraph Browser ["Frontend (Client - Browser)"]
        UI["Visual Grid & Header Controls\n(static/index.html & style.css)"]
        State["State Manager & History Stack\n(static/app.js)"]
        DND["Pointer Drag & Drop Engine\n(Euclidean Slot Finder)"]
        FLIP["FLIP Animation Engine\n(60fps Smooth Transitions)"]
    end

    subgraph Backend ["Backend Server (Flask - app.py)"]
        Router["Flask REST API Router\n(Port 5173 / Auto-Probe)"]
        SessionMgr["Session Manager\n(UUID4 Scoped Workspaces)"]
        Engine["PyMuPDF (fitz) Engine\n(Stream Extraction & Rendering)"]
        Cleaner["Lifecycle Cleanup & Stale Pruner\n(atexit & 12hr Auto-Eviction)"]
    end

    subgraph Disk ["File System Storage (%TEMP%/eropdf-workspace)"]
        PagesDir["pages/{pid}.pdf\n(Lossless Single-Page PDFs)"]
        ThumbsDir["thumbs/{pid}.png\n(Optimized 520px PNG Previews)"]
    end

    UI --> State
    State <--> DND
    State --> FLIP
    State -- "HTTP REST Requests" --> Router
    Router <--> SessionMgr
    SessionMgr <--> Engine
    Engine --> PagesDir
    Engine --> ThumbsDir
    Router -- "Binary Streams & JSON" --> State
    Cleaner -. "Deletes on Exit / Expiry" .-> Disk
```

---

## Detailed Step-by-Step Workflow

### 1. Bootstrapping & Session Allocation
1. When `app.py` runs, it scans `%TEMP%\eropdf-workspace` and removes any orphaned workspaces older than 12 hours (`prune_stale_workspaces()`).
2. It detects a free TCP port (defaulting to `5173`) and binds the Flask WSGI instance.
3. The server triggers a 0.8-second delayed background thread to launch the default operating system browser via `webbrowser.open()`.
4. Upon page load, `boot()` in `static/app.js` issues a `POST /api/session` request.
5. The backend generates a unique hexadecimal `Session` token and initializes two dedicated temporary disk directories:
   - `%TEMP%\eropdf-workspace\<session_id>\pages\`
   - `%TEMP%\eropdf-workspace\<session_id>\thumbs\`
6. An `atexit` hook is registered on the Python process to ensure temporary directories are purged when the server stops.

### 2. File Ingestion & Page Slicing Pipeline
1. **Drop or Select**: The user drops one or more files anywhere on the browser window, or selects them via the file picker.
2. **Transfer**: Files are transmitted via `multipart/form-data` using `XMLHttpRequest` with upload progress monitored and rendered on the top progress bar.
3. **Format Detection & Validation**:
   - `_open_as_pdf(filename, data)` inspects file magic bytes and extensions.
   - If the input is an image (`.png`, `.jpg`, `.jpeg`, `.webp`, `.bmp`, `.gif`, `.tiff`, `.svg`), PyMuPDF converts it directly into a synthetic PDF document via `doc.convert_to_pdf()`.
   - If the file is an encrypted/password-protected PDF, it is rejected immediately with a 400 JSON error message.
4. **Slicing**:
   - For every page in the uploaded document, PyMuPDF creates a single-page slice (`sliver`) via `sliver.insert_pdf(doc, from_page=i, to_page=i, annots=True)`.
   - The slice is written to disk as `{pid}.pdf` with `deflate=True` and `garbage=4` optimization.
5. **Thumbnail Generation**:
   - A rendered raster image of the page is created using PyMuPDF's `get_pixmap()` with an aspect-ratio-preserving zoom factor bounded to a maximum dimension of 520px (`THUMB_MAX_PX`).
   - The thumbnail is saved to `thumbs/{pid}.png`.
6. **Metadata Indexing**:
   - A `Page` data class record is constructed:
     ```python
     Page(id=pid, label=filename, source=source_id, origin=page_num, seq=global_seq, width=w, height=h)
     ```
   - Each upload is assigned a unique `source` token, which the frontend hashes to produce a distinctive HSL tint color badge for that document.
   - The server responds with a JSON array of parsed page descriptors.

### 3. Visual Grid & FLIP Animation Engine
1. **Card Construction**: For each page, an `<article class="card">` DOM element is generated containing:
   - High-DPI thumbnail image `<img class="shot">` fetched lazily from `/api/session/<sid>/thumb/<pid>`.
   - Position badge button (`.pos`) showing the current 1-based index.
   - Source pill tag (`.tag`) indicating the original source filename and original page number.
   - Hover action buttons (`.ops`) for rotating left/right, duplicating, and deleting.
2. **FLIP Animation (First, Last, Invert, Play)**:
   - When the deck order updates (drag, jump, shuffle, sort):
     1. **First**: Records bounding client rectangles of all existing cards (`getBoundingClientRect()`).
     2. **Last**: Appends/reorders cards in the DOM to their target positions.
     3. **Invert**: Computes coordinate delta vector `(dx, dy)` and applies an inverted transform (`translate(dx, dy)`).
     4. **Play**: Animates transforms smoothly to `translate(0, 0)` using a cubic-bezier easing curve (`cubic-bezier(0.2, 0.9, 0.25, 1)`).
   - This ensures continuous 60fps motion without layout recalculation thrashing.

### 4. Interactive Page Manipulations

#### Pointer Drag & Drop Engine
- Uses W3C Pointer Events with `setPointerCapture` for rock-solid tracking even when dragging outside the browser window.
- If multiple cards are selected, dragging any card in the selection lifts the entire group as a unified bundle with a floating numeric count badge (`.stack`).
- As the user hauls the ghost card across the grid, `slotUnder(x, y)` calculates Euclidean distances to neighboring card centers:
  $$\text{dist}^2 = (x - c_x)^2 + (y - c_y)^2$$
- Other cards dynamically part ways in real time to reveal the drop target slot.
- Dragging near the top or bottom boundaries activates smooth automatic stage scrolling (`autoScroll()`).

#### Direct Numeric Jump (`moveTo`)
- Clicking the page number badge transforms the button into a numeric `<input>`.
- The user can type a target index or use `Up`/`Down` arrow keys to increment/decrement.
- Pressing `Enter` or blurring commits the move: the page relocates across the grid, triggers a FLIP transition, and lands with a tactile bounce-shake animation (`.thump`) and haptic pulse.

#### Scramble & Unscramble Algorithms
- **Scramble**: Executes an in-memory Fisher-Yates shuffle over `state.pages`. Re-renders the grid with randomized FLIP delays (`chaos: 180ms`), applies a screen shake keyframe animation (`.quake`) to `#grid`, and fires a rhythmic haptic vibration pattern.
- **Unscramble**: Sorts `state.pages` by their immutable `seq` attributes recorded during file ingestion:
  ```javascript
  state.pages.sort((a, b) => a.seq - b.seq);
  ```
  Returns the entire deck to its original sequence with smooth coordinated transitions.

#### Rotations & Aspect Ratio Compensation
- Pages can be rotated in $\pm 90^\circ$ increments via buttons or `[` and `]` hotkeys.
- The thumbnail is rotated in CSS using `var(--rot)`.
- To prevent turned cards from clipping outside their portrait bounding boxes, `fitScale()` calculates a dynamic compensation factor based on the frame's aspect ratio ($0.74$):
  ```javascript
  function fitScale(page, rot) {
    if (rot % 180 === 0) return 1;
    const fw = 1, fh = 1 / FRAME_AR;
    const contain = Math.min(fw / page.width, fh / page.height);
    const w = page.width * contain, h = page.height * contain;
    return Math.min(fw / h, fh / w);
  }
  ```

#### Deep Undo / Redo Stack
- Every state-mutating action (drag drop, jump, shuffle, sort, delete, duplicate, rotate) pushes a lightweight snapshot `[{id, rot}, ...]` onto `state.past` (up to 120 levels).
- Pressing `Ctrl+Z` or `Ctrl+Y` navigates the history timeline without needing server re-queries.

### 5. Lossless Export Pipeline
1. Clicking **Export PDF** (or pressing `Ctrl+S`) collects the ordered layout payload:
   ```json
   {
     "order": [
       { "id": "4a1b2c3d4e5f", "rotation": 90 },
       { "id": "8g9h0i1j2k3l", "rotation": 0 }
     ],
     "name": "document - remix.pdf"
   }
   ```
2. The payload is sent via `POST /api/session/<sid>/export`.
3. The server allocates a fresh `pymupdf.open()` target document:
   - Iterates sequentially through the requested list.
   - Opens each constituent slice `{pid}.pdf` directly from disk.
   - Inserts the page via `out.insert_pdf(src, annots=True)`.
   - Modulo-rotates the inserted page: `tail.set_rotation((tail.rotation + turn) % 360)`.
4. The output document is finalized using `out.tobytes(garbage=4, deflate=True)`:
   - Unused objects and orphan streams are garbage-collected.
   - Streams are compressed losslessly.
   - Vector graphics, fonts, annotations, and text layers remain 100% intact with zero generational quality loss.
5. The binary PDF payload is streamed back with `Content-Disposition: attachment`. The browser generates a temporary blob URL and triggers the download prompt automatically.

---

## REST API Reference

All API routes communicate using JSON (except thumbnail retrieval and PDF export binary downloads).

| Method | Endpoint | Request Body | Response | Description |
|---|---|---|---|---|
| `GET` | `/` | None | `text/html` | Serves the single-page application interface (`index.html`). |
| `POST` | `/api/session` | None | `{"session": "<sid>"}` | Allocates a new workspace on disk and returns the session ID. |
| `POST` | `/api/session/<sid>/files` | `multipart/form-data` (`files[]`) | `{"pages": [Page, ...]}` | Ingests PDFs/images, slices pages, generates thumbnails, returns metadata. |
| `GET` | `/api/session/<sid>/thumb/<pid>` | None | `image/png` | Streams the cached PNG thumbnail for a specific page. |
| `POST` | `/api/session/<sid>/duplicate` | `{"ids": ["<pid>", ...]}` | `{"pages": [Page, ...]}` | Clones single-page PDFs and thumbnails on disk with fresh IDs. |
| `POST` | `/api/session/<sid>/export` | `{"order": [{"id": "<pid>", "rotation": 0}], "name": "out.pdf"}` | `application/pdf` | Assembles the reordered, rotated pages into a downloadable PDF. |

---

## Keyboard Shortcuts & Gestures

| Shortcut | Action | Scope |
|---|---|---|
| `A` | Open file chooser dialog to add PDFs or images | Global |
| `X` | Scramble all pages randomly | Global |
| `U` | Unscramble pages back to original import order | Global |
| `R` | Reverse the entire page sequence | Global |
| `[` / `]` | Rotate selected page(s) counter-clockwise / clockwise ($90^\circ$) | Selection / All |
| `D` | Duplicate selected page(s) | Selection |
| `Del` / `Backspace` | Delete selected page(s) | Selection |
| `Ctrl + Z` | Undo last action | Global |
| `Ctrl + Y` / `Ctrl + Shift + Z` | Redo action | Global |
| `Ctrl + A` | Select all pages | Global |
| `Ctrl + ←` / `Ctrl + →` | Nudge selected pages left or right by one slot | Selection |
| `Ctrl + S` | Export and download assembled PDF | Global |
| `Esc` | Clear page selection | Global |
| `Shift + Click` | Select continuous range of pages between anchor and target | Grid |
| `Ctrl + Click` | Toggle individual page selection | Grid |

---

## Project Structure

```
EroPdf/
├── app.py              # Flask server, session lifecycle, PyMuPDF slicing & export
├── requirements.txt    # Python package dependencies (Flask, PyMuPDF)
├── run.bat             # Windows one-click runner & virtual environment bootstrapper
├── test_backend.py     # End-to-end unit and integration test suite
├── .gitignore          # Git exclusion rules for venv, cache, and editor files
├── README.md           # Comprehensive project documentation & workflow architecture
└── static/
    ├── index.html      # Responsive single-page application UI layout
    ├── style.css       # Dark theme, layout grid, and CSS keyframe animations
    └── app.js          # State management, FLIP engine, drag-and-drop, hotkeys
```

---

## Testing & Verification

EroPdf includes a backend verification suite in `test_backend.py`. It tests:
- Session creation and lifecycle isolation.
- Mixed-file multi-part upload (portrait PDFs, landscape PDFs, and images in a single batch).
- Page count, source tracking, and aspect-ratio preservation.
- PNG thumbnail generation and error handling.
- Page cloning/duplication.
- Lossless assembly, reordering, and multi-angle rotation validation.
- Error handling (malformed files, missing sessions, bad payloads returning JSON).
- Workspace cleanup verification.

Run the test suite with:

```bash
# Using the virtual environment:
.venv\Scripts\python test_backend.py
# Or on Linux / macOS:
.venv/bin/python test_backend.py
```

Expected output:
```text
ok  sliced 9 pages out of 3 files
ok  thumbnails render (3993 bytes)
ok  page duplicated
ok  exported in the requested order, with rotations
ok  bad input rejected as JSON
ok  temp workspace removed

all backend checks passed
```

---

## License

Personal and open-source project. Free to remix, modify, and distribute.
