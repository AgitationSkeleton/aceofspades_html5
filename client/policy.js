// What the desktop app's window may do outside the game. Kept free of require('electron') so it
// can be tested in plain Node (test/policy.test.js).
//
// - Links out open in the system browser only if they are https pages of the repository on
//   GitHub (releases) or the game's site: nothing the page is given by others (a server's answer, a
//   release's data) can make the app open a file, a custom scheme or another site.
// - Web permissions: only what the game uses (full screen, pointer and keyboard lock, gamepads,
//   the clipboard for invite codes, keeping its storage).

const SITE = 'https://aceofspades.viosarcade.xyz/';

/** May the app open this URL in the system browser? repo: "owner/name" (or null: no GitHub links). */
function externalOk(url, repo) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  if (u.href.startsWith(SITE)) return true;
  return !!repo && u.hostname === 'github.com' && (u.pathname === `/${repo}` || u.pathname.startsWith(`/${repo}/`));
}

const PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write', 'persistent-storage']);

/** May the page have this web permission? */
const permissionOk = (permission) => PERMISSIONS.has(String(permission));

/** The game's file for a request path, inside dir, or null (no way out of it). */
function gameFile(path, dir, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return null; }
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(dir, rel));
  return file.startsWith(dir + path.sep) ? file : null;
}

module.exports = { externalOk, permissionOk, gameFile, SITE };
