# Asaf

One app for every AI. Add your own API key in **Settings**, then chat, build apps, and create images, video and audio with it. Runs on Windows, Mac, Linux, Android phones and tablets, iPhone, iPad, and in the browser.

**[Website](https://abahvictor360-sketch.github.io/Asaf/)** · **[Downloads](https://abahvictor360-sketch.github.io/Asaf/download)**

## What it does

| Screen | What you can do |
| --- | --- |
| **Chat** | Ask questions, attach pictures and files, switch models in the middle of a chat. Turn on **Task** to have it work with files, apps, reminders and alarms on the device |
| **Build** | Describe an app or website and watch it being written and run. Work in a folder on the device or a GitHub repository, with an editor, a terminal, commit and push. It can make pictures, video and sound for the site as it goes |
| **Create** | Create, edit and animate pictures, create and edit video, speech, music, sound effects, change a voice, remove noise, transcribe. **Edit video** cuts, crops and captions raw clips from a request, on the device |
| **Library** | Everything you created, ready to save, share, edit again or add to a project |
| **Settings** | Keys, offline models, environment variables, skills, MCP servers, GitHub |

The Create screen only offers what your keys can do.

**Services:** OpenAI, Anthropic, Google Gemini, OpenRouter, DeepSeek, xAI, Mistral, Groq, Perplexity, Together, Hugging Face, Fireworks, Moonshot, Z.ai, Qwen, Cerebras, Cohere, ElevenLabs, Runway, fal, Replicate, and any other service or local model (such as Ollama) that copies OpenAI's API.

### Offline models

**Settings → Offline models** lists models to try, each with a link to copy. Paste that link, any other Hugging Face page, or a link to a `.gguf` file to download it. A `.gguf` file already on the device works too. After that the model needs no internet and no key. It runs with [wllama](https://github.com/ngxson/wllama) (llama.cpp), on the graphics chip where the device allows it.

Expect simpler answers than from the large online models, most of all in Build. A model needs a little more free memory than the size of its file. Models that ask you to accept terms need a Hugging Face token, saved as the variable `HF_TOKEN`.

### Environment variables

Set them for one project (the key button in Build) or for every project (Settings). Commands, the terminal, Node and Python get all of them. Web pages only get names that start with `VITE_`, `PUBLIC_`, `NEXT_PUBLIC_`, `REACT_APP_` or a similar prefix that marks them as public. AI models see the names, and values are taken out of command output before it is sent to them. They are stored with your keys and never written into the project.

### Browser

**Build → Open a website**, or type an address above any project's preview. A port number such as `3000` opens a site running on the same computer. On a phone, use the computer's network address, such as `192.168.1.20:5173`. The computer and phone apps show any site. In the browser version, sites that refuse to open inside another page stay empty and need a new tab.

### Skills and MCP servers

135 community skills are included; their authors and licences are in `public/skills/LICENSES.txt`. Add more from a file, a folder or a GitHub repository. 

MCP servers give every model new tools. Notion, Linear, GitHub, Hugging Face, Context7 and DeepWiki are ready to add. For any other, give its address or paste the setup text from its page (the `mcpServers` block made for Claude, Cursor or VS Code). Keys, several headers or variables, and signing in through the browser all work. Servers that are programs need the desktop app.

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

### Publish a version

| Workflow | When it runs | What it does |
| --- | --- | --- |
| `test.yml` | Every push | Runs the tests |
| `release.yml` | By hand (**Actions → Release → Run workflow**), or a tag such as `v0.2.0` | Builds and checks the Android, Windows, Mac and Linux files. A tag also puts them on the Releases page |
| `pages.yml` | Every push, and after `release.yml` | Publishes `site/`, the browser version and the newest build for each system |

GitHub keeps builds for 90 days, so run `release.yml` again before changing the website after that.

The website needs **Settings → Pages → Source: GitHub Actions**. Downloads only work for other people when the repository is public.

Android only installs an update over an old version if both have the same signature. Make a key once, keep a copy somewhere safe, and add it under **Settings → Secrets and variables → Actions**:

```sh
keytool -genkeypair -keystore asaf.keystore -alias asaf -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 asaf.keystore   # ANDROID_KEYSTORE_BASE64
```

`ANDROID_KEYSTORE_PASSWORD` is the password you chose.

### Before you publish it

- **iPhone and iPad:** a Mac with Xcode and an Apple developer account. Choose your team under *Signing & Capabilities*.
- **Google Play:** a signed app bundle from Android Studio (*Build → Generate Signed App Bundle*).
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

The same place holds environment variables. Keys are only sent to the service they belong to. Apps that the AI writes run in a sandbox that cannot reach your keys, chats or files.

## Good to know

- The services charge your account for what you use, and building apps or making video can use a lot.
- On phones, services that refuse calls from web pages answer in one piece instead of word by word.
- iPhone and iPad give an app about 30 seconds after you leave it; Asaf continues when you come back. Android and computers keep working.
- Apps can only do what the system allows: Asaf cannot tap around inside other apps.
- Built apps are web apps. They load npm packages from esm.sh, so those need internet access.
- With recent Claude models, a request declined by the model's safety checks is retried on another Claude model.
- OpenAI video is not included, because OpenAI retired that API in September 2026.

## Tests

```sh
npm test               # request formats and app logic
npm run build && npm run test:e2e   # whole app in a browser with pretend AI services
npm run test:desktop   # the desktop app (add xvfb-run -a in front on a server)
```

Set `GGUF=<path to a small model>` to test offline models with a real one.

The last two need Playwright: `npm i --no-save playwright && npx playwright install chromium`.

## Code

- `src/providers` – one adapter per API; add a service in `registry.ts`
- `src/builder` – the app builder: tools, agent loop, bundler, sandbox
- `src/local` – offline models
- `src/workspace` – folders, shell, runtimes, git
- `site` – the website; `scripts/pack-skills.mjs` packs the skills
- `src/ui`, `src/store` – screens and saved data
- `electron`, `android`, `ios` – the app shells
- `api`, `shared` – the web relay
