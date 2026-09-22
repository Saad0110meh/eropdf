"""Backend checks for EroPdf.  Run:  .venv\\Scripts\\python test_backend.py"""

import io

import pymupdf

import app as eropdf


def make_pdf(pages=6, landscape=False):
    doc = pymupdf.open()
    for i in range(1, pages + 1):
        w, h = (842, 595) if landscape else (595, 842)
        page = doc.new_page(width=w, height=h)
        page.insert_text((60, 120), f"PAGE {i}", fontsize=72)
    return doc.tobytes()


def make_png():
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 200, 300))
    pix.set_rect(pix.irect, (30, 140, 220))
    return pix.tobytes("png")


def main() -> int:
    eropdf.WORKSPACE.mkdir(parents=True, exist_ok=True)
    client = eropdf.app.test_client()
    sid = client.post("/api/session").get_json()["session"]

    # one pdf, one landscape pdf and an image, all in a single upload
    res = client.post(
        f"/api/session/{sid}/files",
        data={"files": [
            (io.BytesIO(make_pdf(6)), "notes.pdf"),
            (io.BytesIO(make_pdf(2, landscape=True)), "wide.pdf"),
            (io.BytesIO(make_png()), "scan.png"),
        ]},
        content_type="multipart/form-data",
    )
    assert res.status_code == 200, res.get_json()
    pages = res.get_json()["pages"]
    assert len(pages) == 9, len(pages)
    assert len({p["source"] for p in pages}) == 3         # three distinct sources
    assert [p["seq"] for p in pages] == list(range(1, 10))
    assert pages[6]["width"] > pages[6]["height"]         # landscape survived
    print(f"ok  sliced {len(pages)} pages out of 3 files")

    # thumbnails
    shot = client.get(f"/api/session/{sid}/thumb/{pages[0]['id']}")
    assert shot.status_code == 200 and shot.data[:4] == b"\x89PNG"
    assert client.get(f"/api/session/{sid}/thumb/nosuchpage").status_code == 404
    print(f"ok  thumbnails render ({len(shot.data)} bytes)")

    # duplicate
    twin = client.post(f"/api/session/{sid}/duplicate",
                       json={"ids": [pages[0]["id"]]}).get_json()["pages"][0]
    assert twin["id"] != pages[0]["id"]
    print("ok  page duplicated")

    # export a reordered, rotated stack
    order = [
        {"id": pages[3]["id"], "rotation": 0},
        {"id": pages[0]["id"], "rotation": 90},
        {"id": pages[8]["id"], "rotation": 180},   # the image
        {"id": twin["id"], "rotation": 270},
        {"id": pages[6]["id"], "rotation": 0},     # landscape
    ]
    res = client.post(f"/api/session/{sid}/export", json={"order": order, "name": "remix"})
    assert res.status_code == 200, res.get_json()
    assert res.headers["Content-Disposition"].endswith('filename="remix.pdf"')
    out = pymupdf.open(stream=res.data, filetype="pdf")
    assert out.page_count == 5
    assert [p.rotation for p in out] == [0, 90, 180, 270, 0]
    text = [p.get_text().strip().replace("\n", "") for p in out]
    assert text[0].startswith("PAGE 4") and text[1].startswith("PAGE 1"), text
    print("ok  exported in the requested order, with rotations")

    # things that should fail politely, as JSON
    assert client.post("/api/session/gone/files",
                       data={"files": (io.BytesIO(b"x"), "a.pdf")},
                       content_type="multipart/form-data").status_code == 410
    for payload, name in ((b"not a pdf", "x.pdf"), (b"data", "thing.exe")):
        bad = client.post(f"/api/session/{sid}/files",
                          data={"files": (io.BytesIO(payload), name)},
                          content_type="multipart/form-data")
        assert bad.status_code == 400 and "error" in bad.get_json(), bad.get_json()
    assert client.post(f"/api/session/{sid}/export", json={"order": []}).status_code == 400
    print("ok  bad input rejected as JSON")

    # the workspace cleans up after itself
    eropdf.cleanup()
    assert not (eropdf.WORKSPACE / sid).exists()
    print("ok  temp workspace removed")

    print("\nall backend checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
