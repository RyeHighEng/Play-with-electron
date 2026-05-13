# Play with Electron

Play with Electron is a desktop app for planning, generating, recording, and running Playwright tests with your own LLM API keys.

The packaged app is intended for non-developer users. It includes Electron, the app code, the production Node dependencies, and bundled Playwright browser binaries so users do not need to install Node.js or Playwright themselves.

## Development

Install dependencies:

```sh
npm install
```

Run the app in development mode:

```sh
npm run dev
```

Run a production build without packaging:

```sh
npm run build
```

## Packaging

The package scripts download Chromium into `playwright-browsers/` and copy that folder into the packaged app as an Electron resource. The app then points Playwright at that bundled browser path at runtime.

Create an unpacked app directory for the current OS:

```sh
npm run package
```

Create a Windows installer:

```sh
npm run dist:win
```

Create macOS artifacts:

```sh
npm run dist:mac
```

Create Linux artifacts:

```sh
npm run dist:linux
```

Build outputs are written to `release/`.

## Windows Distribution

For the Windows users you described, build the Windows installer on a Windows machine or Windows CI runner:

```sh
npm ci
npm run dist:win
```

Then share the generated `.exe` installer from `release/` on your shared drive. Users should be able to run the installer without installing Node.js.

Important: Playwright browser binaries are OS-specific. A Windows installer should be built on Windows so `npm run install:browsers` downloads Windows Chromium. A macOS build will bundle macOS Chromium, which is not usable on Windows.

## What Is Bundled

The packaged app includes:

- Electron runtime.
- Built renderer files from `dist/`.
- Built main-process files from `dist-electron/`.
- Runtime helper files from `runtime/`.
- Production dependencies from `node_modules/`, including Playwright.
- Playwright Chromium binaries in `playwright-browsers/`.

The packaged app does not include LLM credentials. Each user enters their own provider, API key, base URL, and model inside the app. Those settings are stored locally in that user's app data directory. API keys are encrypted with Electron `safeStorage`, which uses OS-backed encryption such as DPAPI on Windows.

## Local Secrets

Do not commit API keys or provider tokens. For local development, copy `.env.example` to `.env` and fill in only the values you need. `.env` and `.env.*` are ignored by Git, while `.env.example` stays committed as a safe template.

## Browser Choice

The app can run with either bundled Chromium or an installed Microsoft Edge browser:

- `Bundled Chromium` is fully self-contained and ships with the packaged app.
- `Microsoft Edge` uses Playwright's `msedge` channel and requires Edge to already be installed on the user's machine.

Choose the browser from the cog menu in the sidebar under `Browser`.

If your workplace requires Edge, package the app normally and tell users to select `Microsoft Edge`. Edge itself is not bundled with the app.

## Current Packaging Notes

The app uses `electron-builder`. The package is configured with `asar: false` so the bundled Playwright CLI and browser resources are available as normal files at runtime. This produces a larger app, but it keeps the distribution simpler and avoids requiring external Node or package-runner commands on user machines.

The macOS build in this repo is not configured for notarization or a production app icon yet. Windows signing is also not configured. For internal shared-drive distribution, unsigned installers can work, but users may see OS trust prompts depending on company policy.
