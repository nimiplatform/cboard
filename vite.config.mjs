import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, transformWithEsbuild } from 'vite';
import react from '@vitejs/plugin-react';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(repoRoot, 'public');

// Directories and files under public/ excluded from Nimi packaged output to
// stay comfortably within the 64 MiB unpacked desktop bundle budget while
// keeping all 3,579 offline AAC symbol pictograms intact.
const EXCLUDED_PUBLIC_ENTRIES = [
  'index.html',
  '404.html',
  'service-worker.js',
  'sw.js',
  'manifest.json',
  '__nimi',
  'videos',
  'images/pwa',
  'mediapipe',
  '.well-known'
];

const EMBEDDED_SVG_FONT_STYLE_RE =
  /<style[^>]*>[\s\S]*?@font-face[\s\S]*?<\/style>/gi;
const XML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const XML_DECL_RE = /<\?xml[\s\S]*?\?>/gi;

function optimizeMulberrySvg(raw) {
  return raw
    .replace(EMBEDDED_SVG_FONT_STYLE_RE, '')
    .replace(XML_COMMENT_RE, '')
    .replace(XML_DECL_RE, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/>\s+</g, '><')
    .replace(/([\s,MmLlHhVvCcSsQqTtAaZz-])(\d+\.\d)\d+/g, '$1$2')
    .trim();
}

function shouldCopyPublicFile(relPosix) {
  return !EXCLUDED_PUBLIC_ENTRIES.some(
    (prefix) => relPosix === prefix || relPosix.startsWith(`${prefix}/`)
  );
}

function copyFilteredPublicAssets(srcRoot, destRoot, ogvDir) {
  function walk(currentSrc, currentDest, relBase) {
    const entries = fs.readdirSync(currentSrc, { withFileTypes: true });
    for (const entry of entries) {
      const relPosix = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (!shouldCopyPublicFile(relPosix)) {
        continue;
      }
      const srcPath = path.join(currentSrc, entry.name);
      const destPath = path.join(
        currentDest,
        relPosix === 'ogv' ? ogvDir : entry.name
      );
      if (entry.isDirectory()) {
        fs.mkdirSync(destPath, { recursive: true });
        walk(srcPath, destPath, relPosix);
      } else if (entry.isFile()) {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        if (
          relPosix.startsWith('symbols/mulberry/') &&
          entry.name.endsWith('.svg')
        ) {
          const raw = fs.readFileSync(srcPath, 'utf8');
          fs.writeFileSync(destPath, optimizeMulberrySvg(raw), 'utf8');
          continue;
        }
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }
  walk(srcRoot, destRoot, '');
}

/**
 * Enables JSX inside upstream Cboard `.js` files without renaming 500+ files.
 */
function jsxInJsPlugin() {
  return {
    name: 'cboard-jsx-in-js',
    enforce: 'pre',
    async transform(code, id) {
      const cleanId = id.split('?')[0];
      if (!cleanId.endsWith('.js')) return null;
      if (
        cleanId.includes('/node_modules/') ||
        cleanId.includes('\\node_modules\\')
      ) {
        return null;
      }
      return transformWithEsbuild(code, cleanId, {
        loader: 'jsx',
        jsx: 'automatic'
      });
    }
  };
}

/**
 * Serves public/ during Vite dev (matching relative ./symbols/... requests)
 * and copies budget-optimized public assets into outDir on build.
 */
function cboardPublicAssetsPlugin(outDir, ogvDir) {
  return {
    name: 'cboard-public-assets',
    closeBundle() {
      if (fs.existsSync(outDir)) {
        copyFilteredPublicAssets(publicDir, outDir, ogvDir);
      }
    }
  };
}

export default defineConfig(({ mode, command }) => {
  const isWebRelease = mode === 'web-release';
  const isWebCarrier =
    mode === 'web' || isWebRelease || process.env.NIMI_APP_CARRIER === 'web';
  const outDir = path.resolve(
    repoRoot,
    isWebCarrier ? 'dist-web' : 'dist/renderer'
  );
  const ogvDir = isWebRelease
    ? `_releases/${process.env.NIMI_WEB_VERSION || JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version}/ogv`
    : 'ogv';
  const isProd = command === 'build';

  return {
    base: isWebRelease ? '/' : './',
    publicDir: command === 'serve' ? 'public' : false,
    plugins: [
      nimiAppVitePlugin({
        root: repoRoot,
        ...(isWebRelease ? { release: true } : {}),
        ...(isWebCarrier ? { env: { NIMI_APP_CARRIER: 'web' } } : {})
      }),
      jsxInJsPlugin(),
      react({
        include: /\.(jsx|tsx)$/
      }),
      ...(command === 'build' ? [cboardPublicAssetsPlugin(outDir, ogvDir)] : [])
    ],
    define: {
      'process.env.NODE_ENV': JSON.stringify(
        isProd ? 'production' : 'development'
      ),
      'process.env.PUBLIC_URL': JSON.stringify('.'),
      'process.env.NIMI_OGV_BASE': JSON.stringify(
        isWebRelease ? '/' + ogvDir : './ogv'
      ),
      'process.env.REACT_APP_VERSION': JSON.stringify('0.1.1-nimi'),
      'process.env.REACT_APP_DEV_API_URL': JSON.stringify(''),
      'process.env.REACT_APP_AZURE_INST_KEY': JSON.stringify(''),
      'process.env.REACT_APP_AZURE_APPINSIGHTS_CONNECTION_STRING':
        JSON.stringify(''),
      'process.env.REACT_APP_AZURE_SPEECH_KEY': JSON.stringify(''),
      'process.env.REACT_APP_AZURE_SPEECH_SERVICE_REGION': JSON.stringify(''),
      'process.env.REACT_APP_GOOGLE_FIREBASE_WEB_CLIENT_ID': JSON.stringify(''),
      'process.env.REACT_APP_FACEBOOK_APP_ID': JSON.stringify(''),
      'process.env.REACT_APP_FACEBOOK_APP_NAME': JSON.stringify('Cboard'),
      'process.env.REACT_APP_FACEBOOK_CLIENT_TOKEN': JSON.stringify(''),
      'process.env.REACT_APP_CBOARD_SYMBOLS_API_BASE': JSON.stringify(''),
      global: 'globalThis'
    },
    resolve: {
      alias: {
        path: path.resolve(repoRoot, 'src/nimi/path-shim.js')
      },
      extensions: ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json']
    },
    optimizeDeps: {
      esbuildOptions: {
        loader: {
          '.js': 'jsx'
        }
      }
    },
    build: {
      outDir,
      emptyOutDir: true,
      minify: 'esbuild',
      sourcemap: false,
      commonjsOptions: {
        transformMixedEsModules: true
      }
    },
    server: {
      host: '127.0.0.1',
      port: 4420,
      strictPort: true
    }
  };
});
