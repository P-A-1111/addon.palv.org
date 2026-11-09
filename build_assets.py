#!/usr/bin/env python3
"""
Synchronizes manifest.json, index.json, public/css/index.min.css,
public/js/index.min.js, and modules/*.js into src/assets.ts for Cloudflare Workers.
Includes minification and protection for client modules.
"""
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).parent

manifest_text = (ROOT / "manifest.json").read_text(encoding="utf-8")
index_text = (ROOT / "index.json").read_text(encoding="utf-8")
css_text = (ROOT / "public" / "css" / "index.min.css").read_text(encoding="utf-8")
js_text = (ROOT / "public" / "js" / "index.min.js").read_text(encoding="utf-8")
terms_html = (ROOT / "public" / "terms.html").read_text(encoding="utf-8")
privacy_html = (ROOT / "public" / "privacy.html").read_text(encoding="utf-8")
dmca_html = (ROOT / "public" / "dmca.html").read_text(encoding="utf-8")
docs_html = (ROOT / "public" / "docs.html").read_text(encoding="utf-8")
help_html = (ROOT / "public" / "help.html").read_text(encoding="utf-8")
about_html = (ROOT / "public" / "about.html").read_text(encoding="utf-8")
contact_html = (ROOT / "public" / "contact.html").read_text(encoding="utf-8")
status_html = (ROOT / "public" / "status.html").read_text(encoding="utf-8")
safelink_html = (ROOT / "public" / "safelink.html").read_text(encoding="utf-8")
safelink_js = (ROOT / "public" / "js" / "safelink.js").read_text(encoding="utf-8")
ads_path = ROOT / "public" / "ads.txt" if (ROOT / "public" / "ads.txt").exists() else ROOT / "ads.txt"
ads_txt = ads_path.read_text(encoding="utf-8") if ads_path.exists() else ""

def minify_js(source: str) -> str:
    # 1. Remove multi-line comments /* ... */
    no_block_comments = re.sub(r'/\*[\s\S]*?\*/', '', source)
    lines = []
    for line in no_block_comments.splitlines():
        # Remove single-line comments // ... if not inside a string URL
        cleaned = re.sub(r'(?<!http:)(?<!https:)//.*$', '', line)
        cleaned = cleaned.strip()
        if cleaned:
            lines.append(cleaned)
    minified = "\n".join(lines)
    return minified

modules = {}
modules_dir = ROOT / "modules"
for f in sorted(modules_dir.glob("*.js")):
    raw = f.read_text(encoding="utf-8")
    minified = minify_js(raw)
    modules[f.name] = minified

assets_content = f"""// Auto-generated assets for Cloudflare Worker
export const MANIFEST_JSON = {json.dumps(manifest_text)};
export const INDEX_JSON = {json.dumps(index_text)};
export const CSS_INDEX = {json.dumps(css_text)};
export const JS_INDEX = {json.dumps(js_text)};
export const TERMS_HTML = {json.dumps(terms_html)};
export const PRIVACY_HTML = {json.dumps(privacy_html)};
export const DMCA_HTML = {json.dumps(dmca_html)};
export const DOCS_HTML = {json.dumps(docs_html)};
export const HELP_HTML = {json.dumps(help_html)};
export const ABOUT_HTML = {json.dumps(about_html)};
export const CONTACT_HTML = {json.dumps(contact_html)};
export const STATUS_HTML = {json.dumps(status_html)};
export const SAFELINK_HTML = {json.dumps(safelink_html)};
export const SAFELINK_JS = {json.dumps(safelink_js)};
export const ADS_TXT = {json.dumps(ads_txt)};
export const MODULES: Record<string, string> = {json.dumps(modules, indent=2)};
"""

(ROOT / "src" / "assets.ts").write_text(assets_content, encoding="utf-8")
print(f"Successfully generated src/assets.ts with {len(modules)} protected & minified modules.")
