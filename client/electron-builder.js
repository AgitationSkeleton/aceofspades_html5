// electron-builder's configuration for Ace of Spades for desktop.
//
//   npm run dist:dir        (quick, unpacked, for tests)
//   npm run dist            (installers for this OS)
//   electron-builder --publish always     (.github/workflows/app.yml, on v* tags)
//
// The game's files come from build/app-site (mobile/web.mjs with AOS_APP=desktop
// AOS_APP_OUT=build/app-site, after scripts/build.sh). Publishing to GitHub Releases uploads,
// beside the installers, what electron-updater reads (latest.yml, latest-mac.yml,
// latest-linux.yml with each file's SHA-512, and .blockmap files).
//
// The repository: AOS_REPO ("owner/name"), else the GitHub Actions repository, else the default.
// Signing turns itself on when certificates are given (WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD for
// Windows, CSC_LINK + CSC_KEY_PASSWORD for macOS); without them the builds are unsigned.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function config(env, platform) {
  const full = env.AOS_REPO || env.GITHUB_REPOSITORY || 'AgitationSkeleton/aceofspades_html5';
  const [owner, name] = full.split('/');
  const site = path.join(ROOT, 'build', 'app-site');
  if (!fs.existsSync(path.join(site, 'index.html'))) throw new Error('build/app-site is missing (client/README.md)');
  const winCert = !!(env.WIN_CSC_LINK || env.CSC_LINK);
  const macCert = !!env.CSC_LINK;
  return {
    appId: 'xyz.viosarcade.aceofspades',
    productName: 'Ace of Spades',
    artifactName: 'AceOfSpades-${version}-${os}-${arch}.${ext}',
    directories: { output: 'dist' },
    files: ['main.js', 'preload.js', 'updates.js', 'policy.js', 'icon.png', 'package.json'],
    extraMetadata: { aosRepo: `${owner}/${name}`, homepage: `https://github.com/${owner}/${name}` },
    extraResources: [{ from: '../build/app-site', to: 'game', filter: ['**/*'] }],
    icon: 'icon.png',
    publish: [{ provider: 'github', owner, repo: name, releaseType: 'draft' }],
    forceCodeSigning: (platform === 'win32' && winCert) || (platform === 'darwin' && macCert),
    win: { target: [{ target: 'nsis', arch: ['x64'] }, { target: 'zip', arch: ['x64'] }] },
    nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false },
    mac: {
      target: [{ target: 'dmg', arch: ['universal'] }, { target: 'zip', arch: ['universal'] }],
      category: 'public.app-category.games',
      ...(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID ? { notarize: true } : {}),
    },
    linux: {
      target: [{ target: 'AppImage', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }],
      category: 'Game',
      maintainer: 'Vio',
    },
  };
}

module.exports = config(process.env, process.platform);
