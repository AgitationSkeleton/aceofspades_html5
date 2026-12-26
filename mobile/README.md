# Ace of Spades HTML5 for Android

The website's game as an Android app (Capacitor 8). It carries the built site
(`../dist`, from `scripts/build.sh`), so menus, Skirmish and LAN hosting work with no
connection, full screen (bars hidden; a swipe from the edge shows them), in landscape either
way up, with the screen kept on. Gamepads work as on the website.

The app's page is `https://localhost/`, so the relay and the lobby are named in full in its
`config.js`, which `web.mjs` writes from the site the app belongs to (`AOS_APP_SITE`, default
`https://aceofspades.viosarcade.xyz`): that site's own `config.js` (its lobby, its servers), plus
`relay: wss://<site>/relay`. That site has to allow the origin `https://localhost`:

- the relay allows it by default (`--origins` replaces that list, `--add-origin` adds to it);
- the lobby Worker: `https://localhost` in `ALLOWED_ORIGINS` (`server/worker/wrangler.jsonc`).

The app has no service worker (it has its files). Instead its menu asks GitHub for the latest
release and, when there is a newer one, offers its `.apk` (`AOS_APP_VERSION` is the app's own
version, written into `config.js`). The desktop app (`../client`) uses the same files, made with
`AOS_APP=desktop`.

## Releases and test builds

The **App** workflow (`.github/workflows/app.yml`) builds the release `.apk` with the desktop
apps when a `v*` tag is pushed. Its version codes start at 1000, above every test build, so a
release installs over a test build.

The **Android test build** workflow (`.github/workflows/android.yml`) builds the site and the
app and puts the signed `.apk` on a GitHub pre-release, "Android test N". Start it by hand
(Actions > Android test build > Run workflow, with an optional note on what to test) or by
pushing a tag `android-v...`. The version code is the run number, so each build installs over
the last one and keeps the app's settings and saved levels.

## The signing key

Release builds are signed with the key read from `AOS_KEYSTORE` (the keystore's path),
`AOS_KEYSTORE_PASSWORD`, `AOS_KEY_ALIAS` and `AOS_KEY_PASSWORD`; in the workflow these come from
the repository secrets `AOS_KEYSTORE_BASE64` (the keystore, base64), `AOS_KEYSTORE_PASSWORD`,
`AOS_KEY_ALIAS` and `AOS_KEY_PASSWORD`.

The keystore lives outside the repository (with its alias and password beside it) and must be
backed up. **An update signed with another key will not install over the app**: lose the key
and everyone has to uninstall and install afresh. Never commit it.

## Building locally

Needs Node 22+, JDK 21 and the Android SDK (platform 36), with `JAVA_HOME` and `ANDROID_HOME` set.

```
bash scripts/build.sh            # dist/
cd mobile
npm ci
npm run sync                     # dist -> www/ -> android/ (web.mjs, cap sync)
cd android
./gradlew assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
```

The launcher icons are the website's (`web/icons`), drawn into `android/app/src/main/res`.
