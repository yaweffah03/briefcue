<p align="center"><img src="app/build/briefcue/icons/256x256.png" width="96" alt="Briefcue icon: a line of text and a green cursor on a dark tile"></p>

<div align="center"><strong>Briefcue</strong></div>
<div align="center">A private meeting copilot that answers from your own documents, live, without a bot in your call.<br />Everything runs on your computer.</div>
<br />

## What it is

Briefcue is a meeting companion. Before a meeting you give it the documents that matter: a proposal, a price list, a contract, last quarter's report. During the call, when someone asks a question your documents can answer, Briefcue finds the answer and shows it in a small floating window, with the passages it came from. You stay in the conversation instead of searching for the file.

It also records and transcribes the call, writes notes afterwards, and helps you prepare for the next meeting.

Briefcue is built on [Yogurt](https://github.com/FrigadeHQ/yogurt), the open-source meeting notes app by Frigade, and keeps everything Yogurt does. The meeting copilot, the meeting prep and Briefcue's look are what this fork adds.

## Why

The conversations in our meetings should stay ours. Briefcue puts privacy before speed: your documents, recordings, transcripts and answers never leave your computer, and the AI models run on your computer too. It goes online only to download those models. There is no account and no server that receives your meetings.

## The meeting copilot

- **Documents for each meeting.** Add up to ten PDF, Word (.docx), Markdown or text files to a meeting, or link a folder: its files are read again each time the meeting opens or starts recording, so new, changed and removed files are picked up.
- **Live answers.** When the other side of the call asks a question, Briefcue looks for the answer and shows it in the floating window as it is written, with numbered sources. Questions it can't answer from your material show nothing rather than a guess, and small talk is ignored.
- **Search by meaning.** Answers are found by what a question means, not only by matching words, so "how much does it cost?" finds the pricing section. This works across languages too.
- **This meeting and past ones.** A question that looks back, such as "what did we agree last time?", can be answered from earlier in this call or from your past meetings. You choose which of these it may use.
- **Ask it yourself.** Type a question in the meeting at any time.
- **Fast first answer.** When a meeting with documents starts recording, Briefcue loads its notes model ahead, so the first answer only needs writing time.
- **Works on smaller Macs.** On Macs with less memory, Briefcue checks there is room before it drafts an answer, and lets the model go when memory gets tight. Transcription always comes first.

## Before the meeting

- **Who's coming**, and when you last met each of them.
- **What last time came to**: the next steps from the previous meeting with the same people or in the same series.
- **Documents that follow a series.** A repeating meeting starts with the documents of the last one.

## Everything from Yogurt

- **Live transcripts** of your microphone and the call audio, with speaker names from Zoom, Teams and Meet.
- **Meeting notes** written after the call from the transcript and your own notes.
- **Ask** questions across all your meetings, with answers that link to their sources.
- **99 languages** in multi-language mode.
- **A call alert** that offers to record when a call starts. Briefcue's stays on screen with a sound until you answer it, and it never records without asking.
- **Folders, search, export to Markdown**, and an optional local MCP server for assistant apps on your computer.

## Install

Briefcue is in testing and there are no public downloads yet. Ask for the installer, or build it yourself (see [Development](#development)).

- **Mac** (Apple silicon, macOS 14.4 or newer): open `Briefcue-mac-arm64.dmg` and drag Briefcue to Applications. The test builds aren't signed by Apple, so the first time macOS blocks it: open it once, then click **Open Anyway** in System Settings › Privacy & Security.
- **Windows** (64-bit, Windows 10 version 2004 or newer): run `Briefcue-windows-x64-setup.exe`. Windows warns that it protected your PC because the installer isn't signed: click **More info**, then **Run anyway**. The Windows build is new and less tested than the Mac one, and linking Briefcue to AI apps doesn't work on Windows yet.

On first launch Briefcue downloads its speech and notes models, several GB in all. Each computer needs at least 8 GB of memory; live answers work best with 16 GB or more. Briefcue doesn't update itself: each new version is a new installer.

<details><summary>Where your meetings, documents, settings and models are stored</summary>

- Mac: `~/Library/Application Support/Briefcue` (copies that started as "Yogurt Meeting Copilot" keep that folder).
- Windows: `%APPDATA%\Briefcue`.

Briefcue and Yogurt keep separate folders, so both can be installed side by side.

</details>

## How it works

1. **Record.** Briefcue records your microphone and the sound of the call. No bot joins, so tell the other people you're recording.
2. **Transcribe.** NVIDIA's Parakeet for English and 24 European languages, Whisper for the rest, both through whisper.cpp.
3. **Understand your documents.** EmbeddingGemma turns your documents into searchable meaning, on your computer.
4. **Answer and summarize.** A local Gemma model writes the live answers and the notes, through llama.cpp.

## Development

Briefcue is an Electron app in TypeScript. You need Node.js, pnpm 10 and, on a Mac, Xcode's command line tools and CMake.

```sh
pnpm install
cd app
BRIEFCUE_BUILD=1 pnpm dev           # run Briefcue from source
npx vitest run                      # unit tests
YOGURT_FAKE=1 npx playwright test   # end-to-end tests, with stand-ins for the models
```

`BRIEFCUE_BUILD=1` turns a build into Briefcue: its name, icons, colours and profile folder, and no update feed. Without it you get plain Yogurt. `YOGURT_FAKE=1` runs the app without downloading models.

**Mac installer:**

```sh
cd app
export BRIEFCUE_BUILD=1
node scripts/native.mjs && npx electron-vite build
npx electron-builder --mac --dir --arm64 --publish never --config electron-builder.briefcue.json
codesign --force --deep --sign - dist/mac-arm64/Briefcue.app
npx electron-builder --mac dmg --arm64 --publish never --prepackaged dist/mac-arm64/Briefcue.app --config electron-builder.briefcue.json
```

**Windows installer, built on a Mac:** Briefcue's Windows helpers are the same as Yogurt's and can only be compiled on Windows, so the script reuses them from Yogurt's official Windows installer of the same version. It needs 7-Zip (`brew install sevenzip`).

```sh
cd app
BRIEFCUE_BUILD=1 npx electron-vite build
node scripts/briefcue-windows.mjs path/to/Yogurt-windows-x64.exe
```

More detail on building is in [docs/building.md](docs/building.md), written for Yogurt.

## Credits

Briefcue is a fork of [Yogurt](https://github.com/FrigadeHQ/yogurt) by [Frigade](https://frigade.com), and merges Yogurt's updates as they come out. Both are open source under the [MIT license](LICENSE).
