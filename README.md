# Asaf

One app for every AI. Add your own API key in **Settings**, then chat, build apps, and create images, video and audio with it. Runs on Windows, Mac, Linux, Android phones and tablets, iPhone, iPad, and in the browser.

## What it does

| Screen | What you can do |
| --- | --- |
| **Chat** | Ask questions, attach pictures and files, switch models in the middle of a chat |
| **Build** | Describe an app and watch it being written and run. Edit the code, undo, open it full screen, export a zip |
| **Create** | Create, edit and animate pictures, create and edit video, speech, music, sound effects, change a voice, remove noise, transcribe |
| **Library** | Everything you created, ready to save, share or edit again |
| **Settings** | Add, replace and remove keys |

The Create screen only offers what your keys can do.

**Services:** OpenAI, Anthropic, Google Gemini, OpenRouter, DeepSeek, xAI, Mistral, Groq, Perplexity, Together, Fireworks, Moonshot, Z.ai, Qwen, Cerebras, Cohere, ElevenLabs, Runway, fal, Replicate, and any other service or local model (such as Ollama) that copies OpenAI's API.

## Run it

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
npm install
npm run dev              # in the browser
npm run desktop          # as a desktop app
npm run desktop:package  # make an installer for the computer you are on, in release/
npm run android          # open in Android Studio, then press Run
npm run ios              # open in Xcode, then press Run (needs a Mac)
```

Every push to GitHub also runs `.github/workflows/build.yml`, which makes an Android APK and Windows, Mac and Linux installers. Download them from the run's page under **Actions**.

### Before you publish it

- **iPhone and iPad:** a Mac with Xcode and an Apple developer account. Choose your team under *Signing & Capabilities*.
- **Google Play:** a signed release build from Android Studio (*Build → Generate Signed App Bundle*). The APK made here is a debug build for testing.
- **Windows and Mac:** without a signing certificate, people see a warning the first time they open the app.
- The app ID is `com.asaf.app`. Change it in `capacitor.config.ts`, `package.json`, `android/` and `ios/` before the first release if you want your own; it cannot change afterwards.

### Host the web version

Import the repository in Vercel; `vercel.json` has the settings. Some services refuse calls from web pages, so `api/proxy.js` passes those along. It only forwards to the services listed in `shared/relay-hosts.js` and does not store or log keys. Vercel limits request size, so large uploads through it can fail; use the desktop or phone app for those.

## Where keys are kept

| Device | Storage |
| --- | --- |
| iPhone, iPad | Keychain |
| Android | Encrypted with the Android Keystore |
| Windows, Mac, Linux | Encrypted with the system's key store. On Linux without a keyring they are saved unencrypted, and Settings says so |
| Browser | In the browser, **not encrypted** |

Keys are only sent to the service they belong to. Apps that the AI writes run in a sandbox that cannot reach your keys, chats or files.

## Good to know

- The services charge your account for what you use, and building apps or making video can use a lot.
- On phones, services that refuse calls from web pages answer in one piece instead of word by word.
- Built apps are web apps. They load npm packages from esm.sh, so those need internet access.
- With recent Claude models, a request declined by the model's safety checks is retried on another Claude model.
- OpenAI video is not included, because OpenAI retired that API in September 2026.

## Tests

```sh
npm test               # request formats and app logic
npm run build && npm run test:e2e   # whole app in a browser with pretend AI services
npm run test:desktop   # the desktop app (add xvfb-run -a in front on a server)
```

The last two need Playwright: `npm i --no-save playwright && npx playwright install chromium`.

## Code

- `src/providers` – one adapter per API; add a service in `registry.ts`
- `src/builder` – the app builder: tools, agent loop, bundler, sandbox
- `src/ui`, `src/store` – screens and saved data
- `electron`, `android`, `ios` – the app shells
- `api`, `shared` – the web relay
