import pathlib

root = pathlib.Path(__file__).parent
html_files = list((root / "public").glob("*.html"))
print(f"Checking {len(html_files)} HTML files...")

for h in html_files:
    content = h.read_text(encoding="utf-8")
    assert "monetag" not in content, f"Monetag meta still found in {h}"
    assert "12213800" not in content, f"Monetag vignette ad (12213800) still found in {h}"
    assert "12212839" not in content, f"Monetag SDK (12212839) still found in {h}"
    assert "GTM-KSCFM8SF" in content, f"Missing GTM in {h}"
    assert "instant.page" in content, f"Missing instant.page in {h}"
    assert content.count("2461531") >= 3, f"Fewer than 3 desktop A-ADS (2461531) banner slots in {h}"
    assert content.count("2461530") >= 3, f"Fewer than 3 mobile A-ADS (2461530) banner slots in {h}"
    assert "\u2014" not in content, f"Em dash found in {h}"
    print(f"  ✓ {h.name}: clean of Monetag, valid A-ADS banners, GTM, instant.page, and no em-dashes")

index_ts = (root / "src" / "index.ts").read_text(encoding="utf-8")
assert "12213800" not in index_ts, "Monetag vignette ad still found in src/index.ts"
assert "12212839" not in index_ts, "Monetag SDK still found in src/index.ts"
assert "GTM-KSCFM8SF" in index_ts, "Missing GTM in src/index.ts"
assert "instant.page" in index_ts, "Missing instant.page in src/index.ts"
assert index_ts.count("2461531") >= 3, "Fewer than 3 desktop A-ADS banners in src/index.ts"
assert index_ts.count("2461530") >= 3, "Fewer than 3 mobile A-ADS banners in src/index.ts"
assert "Edge Session Status" not in index_ts, "Edge Session Status still in src/index.ts"
assert "Official Gateway" not in index_ts, "Official Gateway still in src/index.ts"
assert "show_12212839" not in (root / "public" / "js" / "index.min.js").read_text(encoding="utf-8"), "show_12212839 still in index.min.js"
print("✓ All verification checks passed!")
