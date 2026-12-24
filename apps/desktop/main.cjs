// LocalOCR desktop shell (Electron).
//
// The window loads the bundled web core (prepared by
// apps/shared/prepare-web.mjs into ./web) through a custom app://
// protocol instead of file://, because ES modules, Web Workers and
// WebAssembly all require a secure, non-opaque origin. The OCR engine
// and language data are bundled, so the installed app works fully
// offline and produces exactly the same results as the website.

const { app, BrowserWindow, protocol, shell } = require('electron');
const { readFile } = require('node:fs/promises');
const { extname, join, normalize } = require('node:path');

const WEB_ROOT = join(__dirname, 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    const { pathname } = new URL(request.url);
    const relative = normalize(decodeURIComponent(pathname))
      .replace(/^(\.\.[/\\])+/, '')
      .replace(/^[/\\]/, '');
    const filePath = join(WEB_ROOT, relative === '' ? 'index.html' : relative);
    if (!filePath.startsWith(WEB_ROOT)) {
      return new Response('Forbidden', { status: 403 });
    }
    try {
      const body = await readFile(filePath);
      return new Response(body, {
        headers: {
          'content-type': MIME_TYPES[extname(filePath)] ?? 'application/octet-stream',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 360,
    minHeight: 560,
    autoHideMenuBar: true,
    title: 'LocalOCR',
    icon: join(WEB_ROOT, 'icons', 'icon-512.png'),
    webPreferences: {
      // The web core needs no Node access; keep it fully sandboxed.
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  window.loadURL('app://localocr/index.html');
  // External links (e.g. the GitHub repo) open in the system browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  registerAppProtocol();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
