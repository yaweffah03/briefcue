# Yogurt for Raycast

Search meeting notes and control Yogurt recording from Raycast on Mac.

- Search titles, notes, and transcripts with a meeting detail pane.
- Read recent meetings and export a meeting as Markdown to Downloads.
- See upcoming calendar meetings and start recording for an event.
- Start, stop, pause, and resume recordings from the keyboard.
- Ask Yogurt a question and read the meetings used in its answer.
- Use `@yogurt` in Raycast AI with confirmation before recording changes.

Yogurt must be installed in Applications and already running. In Yogurt
Settings › Connections, enable “Let AI apps read your meetings”. Recording
controls also need “Let AI apps make changes”. Older builds call the settings
section “AI apps”. Calendar commands need a calendar connected in Yogurt.

The regular commands talk only to Yogurt's local MCP helper. Ask Yogurt uses
Yogurt's local model. Using `@yogurt` sends tool results into Raycast AI chat
context, where Raycast's AI processing and retention settings apply.

The extension does not store meeting content. Copy actions write to the clipboard.
Export writes a uniquely named Markdown file to Downloads, without replacing files.
Raycast clipboard history and any syncing of Downloads are controlled separately.

Search and Recent show up to 100 meetings. Search can find older meetings.
Pause and Resume are separate commands because the MCP API does not report paused
state. Upcoming events with existing notes offer View Notes to avoid duplicates.
There are no meeting links into Yogurt yet.

## Development

Use Node.js 22.22.2 or later.

```sh
npm ci
npx ray develop     # load the extension into Raycast and watch for changes
npm test
npm run typecheck
npm run lint
```

Tests run against `tests/stub-mcp.mjs`, which serves fictional meetings and never
contacts Yogurt.

`@yogurt` needs Raycast AI. See [Raycast AI extensions](https://developers.raycast.com/ai/create-an-ai-extension)
and the [Raycast CLI](https://developers.raycast.com/information/developer-tools/cli).
