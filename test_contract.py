"""
Validates that index.json matches the BitChord QuickJS module contract
and manifest.json matches the official BitChord HTTP Addon contract.

Run:  python3 test_contract.py
"""
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).parent

# ── 1. Validate manifest.json (Native BitChord Addon Protocol) ─────────────
manifest_path = ROOT / "manifest.json"
assert manifest_path.exists(), "manifest.json does not exist"
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

assert manifest.get("id"), "manifest.json missing 'id'"
assert manifest.get("name"), "manifest.json missing 'name'"
assert manifest.get("version") == "2.5.0", f"manifest.json version must be 2.5.0, got {manifest.get('version')}"
assert "resources" in manifest and isinstance(manifest["resources"], list), "manifest.json missing 'resources'"
assert "search" in manifest["resources"], "manifest.json resources must declare 'search'"
assert "stream" in manifest["resources"], "manifest.json resources must declare 'stream'"
assert "category:music" in manifest, "manifest.json must declare 'category:music' for BitChord module recognition"
assert "settings" in manifest and isinstance(manifest["settings"], list), "manifest.json missing 'settings'"
quality_setting = next((s for s in manifest["settings"] if s.get("key") == "quality"), None)
assert quality_setting, "manifest.json missing 'quality' setting"
assert len(quality_setting.get("options", [])) >= 2, "quality setting must have at least 2 options"
print("  ✓ [manifest.json] Native BitChord HTTP Addon manifest valid (quality options configured)")

# ── 2. Validate index.json (QuickJS Modules Repository) ─────────────────────
index_path = ROOT / "index.json"
assert index_path.exists(), "index.json does not exist"
index_data = json.loads(index_path.read_text(encoding="utf-8"))

assert "category:music" in index_data, "index.json must contain 'category:music'"
modules = index_data["category:music"]
assert isinstance(modules, list), "'category:music' in index.json must be a list"
assert len(modules) >= 2, f"Expected at least 2 modules in index.json, got {len(modules)}"

for module in modules:
    assert module.get("id"), f"Module missing 'id': {module}"
    assert module.get("name"), f"Module missing 'name': {module}"
    assert module.get("version"), f"Module missing 'version': {module}"
    assert module.get("download", "").startswith("modules/"), \
        f"download must start with 'modules/': {module['id']}"

    tags = module.get("tags", [])
    assert isinstance(tags, list), f"tags must be a list: {module['id']}"
    assert isinstance(module.get("code", 0), int), f"code must be an integer: {module['id']}"

    source_path = ROOT / module["download"]
    assert source_path.exists(), f"JS source not found: {source_path}"
    source = source_path.read_text(encoding="utf-8")

    assert "module.exports.searchTracks" in source, f"{module['id']}: missing searchTracks export"
    assert "module.exports.getTrackStreamUrl" in source, f"{module['id']}: missing getTrackStreamUrl export"
    assert source.count("{") == source.count("}"), f"{module['id']}: unbalanced braces"
    assert source.count("(") == source.count(")"), f"{module['id']}: unbalanced parentheses"
    assert not re.search(r"(api[_-]?secret|auth[_-]?token)\s*[:=]\s*[\"'][^\"']+[\"']", source, re.I), \
        f"{module['id']}: contains hardcoded credentials"
    assert "XMLHttpRequest" not in source, f"{module['id']}: must use fetch(), not XMLHttpRequest"
    print(f"  ✓ [index.json] {module['id']} ({module['version']})")

print("\nBitChord module contract & manifest: valid in all files.")
