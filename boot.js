// ============================================================
// Violet - start-up guard
//
// This tiny file starts the real app (main.js). If a bug ever stops Violet from
// starting, it does NOT just crash: it shows a rescue window that
//   - finds a fixed version and installs it (Windows/Linux do it by themselves,
//     Mac downloads the new .dmg),
//   - lets you copy the error to send,
//   - and writes it to violet-errors.log.
// Keep this file small and boring: it must never break.
// ============================================================
const path = require('path');
const fs = require('fs');

let started = false;
try {
  require('./main.js');
  started = true;
} catch (err) {
  rescue(err);
}

function rescue(err) {
  const { app, dialog, clipboard, shell } = require('electron');
  const text = String((err && err.stack) || err);
  const log = (line) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'violet-errors.log'), `[${new Date().toISOString()}] START-UP FAILED (v${app.getVersion()})\n${line}\n\n`); } catch { } };
  log(text);
  const releases = 'https://github.com/wwentland5-bit/violet/releases/latest';

  app.whenReady().then(async () => {
    // 1. Try to fix it by updating (a broken version is usually fixed in the next one)
    let found = null;
    if (process.platform !== 'darwin' && app.isPackaged) {
      try {
        const { autoUpdater } = require('electron-updater');
        autoUpdater.autoDownload = true;
        autoUpdater.autoInstallOnAppQuit = true;
        const downloaded = new Promise((resolve, reject) => {
          autoUpdater.once('update-downloaded', (i) => resolve(i));
          autoUpdater.once('update-not-available', () => resolve(null));
          autoUpdater.once('error', reject);
        });
        await autoUpdater.checkForUpdates();
        found = await Promise.race([downloaded, new Promise((r) => setTimeout(() => r(null), 180000))]);
        if (found) {
          const r = await dialog.showMessageBox({
            type: 'info', title: 'Violet', buttons: ['Restart and fix', 'Later'], defaultId: 0,
            message: `Violet couldn't start, but a fixed version (${found.version}) is ready.`,
            detail: 'Restart now to install it.'
          });
          if (r.response === 0) { autoUpdater.quitAndInstall(true, true); return; }
          app.quit(); return;
        }
      } catch (e) { log('Rescue update failed: ' + ((e && e.message) || e)); }
    }

    // 2. No fix available yet (or Mac): explain, offer the download page and the error
    const r = await dialog.showMessageBox({
      type: 'error', title: 'Violet',
      buttons: process.platform === 'darwin' ? ['Download the newest Violet', 'Copy the error', 'Quit'] : ['Open the download page', 'Copy the error', 'Quit'],
      defaultId: 0, cancelId: 2,
      message: 'Violet hit a problem while starting.',
      detail: (process.platform === 'darwin'
        ? 'Download the newest version and drag it into Applications (replace the old one).'
        : 'No fixed version is out yet. Check the download page in a little while, or send the error so it can be fixed.') +
        `\n\n${text.split('\n').slice(0, 3).join('\n')}`
    });
    if (r.response === 0) await shell.openExternal(releases);
    if (r.response === 1) clipboard.writeText(`Violet ${app.getVersion()} (${process.platform}) couldn't start:\n${text}`);
    app.quit();
  });
}

module.exports = { started };
