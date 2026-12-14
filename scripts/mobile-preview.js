const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// When executed under plain Node (e.g. `npm run mobile:preview`), sync mobile/www and relaunch under Electron.
if (!process.versions.electron) {
  const smoke = process.argv.includes('--smoke-test');
  if (!process.argv.includes('--no-build')) {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-mobile-web.js')], {
      cwd: ROOT,
      stdio: 'inherit',
    });
  }
  const electronExe = require('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [__filename, ...(smoke ? ['--smoke-test'] : [])];
  if (smoke) args.push('--no-sandbox', '--disable-gpu', '--in-process-gpu');
  const child = spawn(electronExe, args, { cwd: ROOT, env, stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code || 0));
  return;
}

const { app, BrowserWindow, session } = require('electron');
const smokeTest = process.argv.includes('--smoke-test');
if (smokeTest) {
  app.disableHardwareAcceleration();
  app.setPath('userData', path.join(ROOT, '.tmp-mobile-preview'));
} else {
  app.setPath('userData', path.join(app.getPath('appData'), 'tgkid-mobile-preview'));
}

app.whenReady().then(async () => {
  if (smokeTest) {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (_d, cb) => cb({ cancel: true }));
  }
  const win = new BrowserWindow({
    width: 406,
    height: 876,
    useContentSize: false,
    show: !smokeTest,
    title: 'TG-KID Mobile Preview (iPhone 390x844)',
    backgroundColor: '#0f131d',
    icon: path.join(ROOT, 'src', 'logo', 'logo.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'persist:tgkid-mobile-preview',
    },
  });

  // Match typical iPhone viewport inner size cleanly (~390x844)
  if (!smokeTest) win.setContentSize(390, 844);
  win.webContents.setUserAgent(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
  );

  // Stub iOS native notification bridge in preview so notification calls display OS alerts & console logs
  win.webContents.on('did-finish-load', () => {
    win.webContents.executeJavaScript(`(() => {
      if (!window.webkit) {
        window.webkit = {
          messageHandlers: {
            tgkidNotify: {
              postMessage: (p) => console.log('[MobilePreview iOS Notify]', JSON.stringify(p)),
            },
          },
        };
      }
    })();`).catch(() => {});
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) {
      win.webContents.toggleDevTools();
      event.preventDefault();
    } else if (input.type === 'keyDown' && (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r'))) {
      win.webContents.reloadIgnoringCache();
      event.preventDefault();
    }
  });

  await win.loadFile(path.join(ROOT, 'mobile', 'www', 'index.html'));

  if (smokeTest) {
    const info = await win.webContents.executeJavaScript(`(async () => {
      for (let i = 0; i < 80 && (typeof window.tg !== 'object' || typeof loadFolders !== 'function'); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      return {
        hasTg: !!window.tg,
        hasVendor: !!window.TGVendor,
        isMobile: document.body.classList.contains('is-mobile'),
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        titlebarHeight: Math.round(document.getElementById('titlebar').getBoundingClientRect().height),
        tbLeftHidden: getComputedStyle(document.querySelector('#titlebar .tb-left')).display === 'none',
        sideThemeVisible: !!(document.getElementById('side-theme-btn') && getComputedStyle(document.getElementById('side-theme-btn')).display !== 'none'),
      };
    })()`);
    console.log('[mobile:preview:smoke]', JSON.stringify(info));
    try { fs.rmSync(path.join(ROOT, '.tmp-mobile-preview'), { recursive: true, force: true }); } catch {}
    app.exit(info.hasTg && info.hasVendor && info.isMobile && info.tbLeftHidden && info.titlebarHeight === 0 && info.sideThemeVisible ? 0 : 1);
  }
});

app.on('window-all-closed', () => app.quit());
