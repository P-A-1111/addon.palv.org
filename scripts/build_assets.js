const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

const read = (rel) => {
  const p = path.join(ROOT, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
};

const minifyJs = (source) => {
  const noBlock = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return noBlock
    .split(/\r?\n/)
    .map(line => line.replace(/(?<!https?:)\/\/.*$/, '').trim())
    .filter(Boolean)
    .join('\n');
};

// Módulos que entregam MP3/Opus/AAC ficam no disco, mas não são embutidos nem
// servidos ao cliente: o catálogo só anuncia FLAC lossless/hi-res.
const EXCLUDED_MODULES = new Set([
  'audius.js',
  'audius_REDACTED.js',
  'deemix_bridge.js',
  'kugou.js',
  'kuwo.js',
  'migu.js',
  'melon.js',
  'qq.js',
  'arweave_audio.js'
]);

const modulesDir = path.join(ROOT, 'modules');
const modules = {};
const moduleFiles = fs.readdirSync(modulesDir)
  .filter(f => f.endsWith('.js') && !EXCLUDED_MODULES.has(f))
  .sort();

for (const file of moduleFiles) {
  const content = fs.readFileSync(path.join(modulesDir, file), 'utf8');
  modules[file] = minifyJs(content);
}

const assetsContent = `// Auto-generated assets for BitChord Gateway
export const MANIFEST_JSON = ${JSON.stringify(read('manifest.json'))};
export const INDEX_JSON = ${JSON.stringify(read('index.json'))};
export const CSS_INDEX = ${JSON.stringify(read('public/css/index.min.css'))};
export const JS_INDEX = ${JSON.stringify(read('public/js/index.min.js'))};
export const TERMS_HTML = ${JSON.stringify(read('public/terms.html'))};
export const PRIVACY_HTML = ${JSON.stringify(read('public/privacy.html'))};
export const DMCA_HTML = ${JSON.stringify(read('public/dmca.html'))};
export const DOCS_HTML = ${JSON.stringify(read('public/docs.html'))};
export const HELP_HTML = ${JSON.stringify(read('public/help.html'))};
export const ABOUT_HTML = ${JSON.stringify(read('public/about.html'))};
export const CONTACT_HTML = ${JSON.stringify(read('public/contact.html'))};
export const STATUS_HTML = ${JSON.stringify(read('public/status.html'))};
export const SAFELINK_HTML = ${JSON.stringify(read('public/safelink.html'))};
export const SAFELINK_JS = ${JSON.stringify(read('public/js/safelink.js'))};
export const ADS_TXT = ${JSON.stringify(read('ads.txt'))};
export const HI192_JSON = ${JSON.stringify(read('config/hi192.json') || '{"items":[]}')};
export const MODULES: Record<string, string> = ${JSON.stringify(modules, null, 2)};
`;

fs.writeFileSync(path.join(ROOT, 'src', 'assets.ts'), assetsContent, 'utf8');
console.log(`Successfully generated src/assets.ts with ${moduleFiles.length} modules.`);
