import pathlib

root = pathlib.Path(__file__).parent
html_files = list((root / "public").glob("*.html"))
print(f"Checking {len(html_files)} HTML files...")

for h in html_files:
    content = h.read_text(encoding="utf-8")
    assert '<meta name="monetag" content="eeeaf497fdc08e38a24b8dc7b4d7a2df">' in content, f"Missing monetag in {h}"
    assert "\u2014" not in content, f"Em dash found in {h}"
    print(f"  ✓ {h.name}: valid monetag and no em-dashes")

index_ts = (root / "src" / "index.ts").read_text(encoding="utf-8")
assert "Edge Session Status" not in index_ts, "Edge Session Status still in src/index.ts"
assert "Official Gateway" not in index_ts, "Official Gateway still in src/index.ts"
assert "show_12212839" in (root / "public" / "js" / "index.min.js").read_text(encoding="utf-8"), "show_12212839 missing in index.min.js"
print("✓ All verification checks passed!")
