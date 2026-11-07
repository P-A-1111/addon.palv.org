import pathlib

root = pathlib.Path(__file__).parent
html_files = list((root / "public").glob("*.html"))
print(f"Checking {len(html_files)} HTML files...")

for h in html_files:
    content = h.read_text(encoding="utf-8")
    assert '<meta name="monetag" content="eeeaf497fdc08e38a24b8dc7b4d7a2df">' in content, f"Missing monetag meta in {h}"
    assert "12213799" in content, f"Missing Monetag pop ad (12213799) in {h}"
    assert "12213800" in content, f"Missing Monetag vignette ad (12213800) in {h}"
    assert "12212839" in content, f"Missing Monetag SDK (12212839) in {h}"
    assert "6c4ebf7dceef69d2b54aafbcf7fec247" in content, f"Missing Highrevenueformat desktop ad in {h}"
    assert "21a708fb8dc7b283fa7cf780baa6c8bf" in content, f"Missing Highrevenueformat mobile ad in {h}"
    assert "\u2014" not in content, f"Em dash found in {h}"
    print(f"  ✓ {h.name}: valid ads (pop, vignette, banners) and no em-dashes")

index_ts = (root / "src" / "index.ts").read_text(encoding="utf-8")
assert "12213799" in index_ts, "Missing pop ad in src/index.ts"
assert "12213800" in index_ts, "Missing vignette ad in src/index.ts"
assert "6c4ebf7dceef69d2b54aafbcf7fec247" in index_ts, "Missing desktop banner in src/index.ts"
assert "21a708fb8dc7b283fa7cf780baa6c8bf" in index_ts, "Missing mobile banner in src/index.ts"
assert "Edge Session Status" not in index_ts, "Edge Session Status still in src/index.ts"
assert "Official Gateway" not in index_ts, "Official Gateway still in src/index.ts"
assert "show_12212839" in (root / "public" / "js" / "index.min.js").read_text(encoding="utf-8"), "show_12212839 missing in index.min.js"
print("✓ All verification checks passed!")
