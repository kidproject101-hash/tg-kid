const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version || '1.0.0';

function extractBodyHtml(fullHtml) {
  const m = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(String(fullHtml || ''));
  const inner = m ? m[1] : String(fullHtml || '');
  return inner.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').trim();
}

function extractBodyAttrs(fullHtml) {
  const m = /<body([^>]*)>/i.exec(String(fullHtml || ''));
  return m ? m[1] : ' class="dark" data-accent="matcha" data-bubbles="tail" data-density="cozy" data-wallpaper="dots"';
}

function extractHeadLinks(fullHtml) {
  const m = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(String(fullHtml || ''));
  const head = m ? m[1] : '';
  return head.replace(/<link[^>]*href=["']style\.css["'][^>]*>/gi, '').trim();
}

async function main() {
  const wwwDir = path.join(ROOT, 'mobile', 'www');
  const distDir = path.join(ROOT, 'dist');
  fs.mkdirSync(wwwDir, { recursive: true });
  fs.mkdirSync(distDir, { recursive: true });

  // 1) Bundle GramJS + QRCode browser vendor bundle (iOS 15.8 / Android safe: no regex lookbehind, target ios14)
  const empty = path.join(ROOT, 'mobile', 'src', 'empty-shim.js');
  const globalsInject = path.join(ROOT, 'mobile', 'src', 'vendor-globals.js');
  const ios15PatchPlugin = {
    name: 'ios15-regex-patch',
    setup(build) {
      build.onLoad({ filter: /markdownv2\.js$/ }, (args) => {
        let contents = fs.readFileSync(args.path, 'utf8');
        contents = contents.split("message = message.replace(/(?<!\\!)\\[([^\\]]+)\\]\\(([^)]+)\\)/g, '<a href=\"$2\">$1</a>');")
          .join("message = message.replace(/(^|[^!])\\[([^\\]]+)\\]\\(([^)]+)\\)/g, '$1<a href=\"$3\">$2</a>');");
        if (/\(\?<[=!]/.test(contents)) {
          throw new Error('Failed to patch regex lookbehind in ' + args.path);
        }
        return { contents, loader: 'js' };
      });
    },
  };
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'mobile', 'src', 'vendor-entry.js')],
    bundle: true,
    outfile: path.join(wwwDir, 'vendor-tg.js'),
    platform: 'browser',
    target: ['ios15', 'chrome90'],
    format: 'iife',
    minify: true,
    inject: [globalsInject],
    plugins: [ios15PatchPlugin],
    define: {
      'global': 'globalThis',
      'process.env.NODE_ENV': '"production"',
    },
    alias: {
      'fs': empty,
      'constants': empty,
      'node-localstorage': empty,
      'socks': empty,
      'net': empty,
      'tls': empty,
      'dns': empty,
      'child_process': empty,
      'dgram': empty,
      'http': empty,
      'https': empty,
      'zlib': empty,
      'os': require.resolve('os-browserify/browser'),
      'path': require.resolve('path-browserify'),
      'crypto': require.resolve('crypto-browserify'),
      'stream': require.resolve('stream-browserify'),
      'events': require.resolve('events/'),
      'util': require.resolve('util/'),
      'assert': require.resolve('assert/'),
      'buffer': require.resolve('buffer/'),
    },
  });

  // 2) Read shared renderer UI files
  const rDir = path.join(ROOT, 'renderer');
  const htmlRaw = fs.readFileSync(path.join(rDir, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(rDir, 'style.css'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(rDir, 'renderer.js'), 'utf8');
  const bridgeJs = fs.readFileSync(path.join(rDir, 'mobile-bridge.js'), 'utf8');
  const bodyHtml = extractBodyHtml(htmlRaw);
  const bodyAttrs = extractBodyAttrs(htmlRaw);
  const headInner = extractHeadLinks(htmlRaw);

  const hashHex = crypto.createHash('sha256')
    .update(VERSION)
    .update(bodyHtml)
    .update(css)
    .update(rendererJs)
    .update(bridgeJs)
    .digest('hex')
    .slice(0, 16);
  const buildHash = `${VERSION}-${hashHex}`;

  fs.writeFileSync(path.join(wwwDir, 'style.css'), css, 'utf8');
  fs.writeFileSync(path.join(wwwDir, 'mobile-bridge.js'), bridgeJs, 'utf8');
  fs.writeFileSync(path.join(wwwDir, 'renderer.js'), rendererJs, 'utf8');

  const iconsSrcDir = path.join(rDir, 'icons');
  const iconsDstDir = path.join(wwwDir, 'icons');
  if (fs.existsSync(iconsSrcDir)) {
    fs.mkdirSync(iconsDstDir, { recursive: true });
    for (const f of fs.readdirSync(iconsSrcDir)) {
      if (f.endsWith('.png')) fs.copyFileSync(path.join(iconsSrcDir, f), path.join(iconsDstDir, f));
    }
  }

  // 3) Write OTA Boot Loader (loads cached OTA update if newer than bundled APK/IPA!)
  const otaBootJs = `// TG-KID Mobile OTA Hot-Update Bootloader
(function () {
  var BUNDLED_VER = ${JSON.stringify(VERSION)};
  var BUNDLED_HASH = ${JSON.stringify(buildHash)};
  window.__TGKID_BUNDLED_VERSION__ = BUNDLED_VER;
  window.__TGKID_ACTIVE_HASH__ = BUNDLED_HASH;
  window.__TGKID_FORCE_MOBILE__ = true;

  function cmpVer(a, b) {
    var pa = String(a || '0').replace(/^v/i, '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
    var pb = String(b || '0').replace(/^v/i, '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
    for (var i = 0; i < 3; i++) {
      var x = pa[i] || 0, y = pb[i] || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  function loadScriptSrc(src, done) {
    var s = document.createElement('script');
    s.src = src;
    s.onload = function () { if (done) done(); };
    s.onerror = function () { if (done) done(); };
    document.body.appendChild(s);
  }

  function loadBlobCode(code, done) {
    var url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    loadScriptSrc(url, function () {
      URL.revokeObjectURL(url);
      if (done) done();
    });
  }

  function bootBundled() {
    loadScriptSrc('mobile-bridge.js', function () {
      loadScriptSrc('renderer.js');
    });
  }

  try {
    var req = indexedDB.open('tgkid-ota-db', 1);
    req.onupgradeneeded = function () {
      var db = req.result;
      if (!db.objectStoreNames.contains('bundles')) db.createObjectStore('bundles');
    };
    req.onerror = bootBundled;
    req.onsuccess = function () {
      try {
        var db = req.result;
        var tx = db.transaction('bundles', 'readonly');
        var getReq = tx.objectStore('bundles').get('active');
        getReq.onerror = bootBundled;
        getReq.onsuccess = function () {
          var ota = getReq.result;
          if (ota && ota.buildHash && ota.buildHash !== BUNDLED_HASH && cmpVer(ota.version, BUNDLED_VER) >= 0 && ota.bodyHtml && ota.rendererJs) {
            window.__TGKID_BUNDLED_VERSION__ = ota.version || BUNDLED_VER;
            window.__TGKID_ACTIVE_HASH__ = ota.buildHash;
            if (ota.css) {
              var baseLink = document.getElementById('bundled-style');
              if (baseLink) baseLink.disabled = true;
              var st = document.createElement('style');
              st.id = 'ota-style';
              st.textContent = ota.css;
              document.head.appendChild(st);
            }
            document.body.innerHTML = ota.bodyHtml;
            loadBlobCode(ota.bridgeJs || '', function () {
              loadBlobCode(ota.rendererJs);
            });
          } else {
            bootBundled();
          }
        };
      } catch (e) {
        bootBundled();
      }
    };
  } catch (e) {
    bootBundled();
  }
})();
`;
  fs.writeFileSync(path.join(wwwDir, 'ota-boot.js'), otaBootJs, 'utf8');

  const mobileHtml = `<!DOCTYPE html>
<html lang="en">
<head>
${headInner}
  <link id="bundled-style" rel="stylesheet" href="style.css" />
</head>
<body${bodyAttrs}>
${bodyHtml}
  <script src="vendor-tg.js"></script>
  <script src="ota-boot.js"></script>
</body>
</html>
`;
  fs.writeFileSync(path.join(wwwDir, 'index.html'), mobileHtml, 'utf8');

  // 4) Emit OTA Manifest & OTA Bundle into dist/ so Desktop builds auto-publish Mobile updates!
  const otaPayload = {
    ok: true,
    version: VERSION,
    buildHash,
    updatedAt: Date.now(),
    bodyHtml,
    css,
    rendererJs,
    bridgeJs,
  };
  fs.writeFileSync(path.join(distDir, 'ota-bundle.json'), JSON.stringify(otaPayload), 'utf8');
  fs.writeFileSync(path.join(distDir, 'ota-manifest.json'), JSON.stringify({
    ok: true,
    name: 'TG-KID',
    version: VERSION,
    buildHash,
    otaBundleUrl: 'ota-bundle.json',
    updatedAt: otaPayload.updatedAt,
  }, null, 2), 'utf8');

  // 5) Sync MARKETING_VERSION in iOS Xcode project & copy web assets into andriod/ and ios/
  const pbxPath = path.join(ROOT, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
  if (fs.existsSync(pbxPath)) {
    const pbx = fs.readFileSync(pbxPath, 'utf8')
      .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${VERSION};`);
    fs.writeFileSync(pbxPath, pbx, 'utf8');
  }

  const { execFileSync } = require('child_process');
  const capCli = path.join(ROOT, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
  if (fs.existsSync(capCli) && (fs.existsSync(path.join(ROOT, 'andriod')) || fs.existsSync(path.join(ROOT, 'ios')))) {
    execFileSync(process.execPath, [capCli, 'copy'], { cwd: ROOT, stdio: 'inherit' });
  }

  console.log(`[mobile:build] Built mobile/www, synced andriod/ + ios/, & wrote dist/ota-bundle.json (buildHash=${buildHash})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
