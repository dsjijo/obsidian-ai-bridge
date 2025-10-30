# Obsidian AI Bridge

AI Bridge is an Obsidian plugin that adds an integrated retrieval-augmented generation (RAG) chat experience to your vault. It pairs Google Gemini models with a local index of your notes so you can ask questions, reference past conversations, and see which files are indexed at a glance.

## Features

- **Modern RAG chat view** with split layout, avatars, message metadata, and responsive design.
- **Conversation history sidebar** that lets you resume, rename, or delete past chats.
- **Index visibility** via a navbar showing total, indexed, and skipped files; click "Unindexed" to review skipped paths.
- **Gemini powered answering** that cites source notes and keeps short recent history in context.
- **Typing indicator and clipboard actions** so you know when the model is working and can copy responses quickly.
- **Index management** with full rebuilds and throttled incremental updates.
- **Custom prompt workflows** (e.g., meeting-note summarisation) that can turn a raw transcript into structured notes with one command.

## Installation

1. Clone or download this repository into your Obsidian vault under `.obsidian/plugins/obsidian-ai-bridge`.
2. Install dependencies and build the bundle:
   ```cmd
   npm install
   npm run build
   ```
3. In Obsidian, open **Settings → Community Plugins**, enable third-party plugins, then enable **AI Bridge**.

## Configuration

Open **Settings → AI Bridge** to provide:

- **Gemini API key** and optional base URL (for enterprise routing or proxies).
- **Embedding model** (default `text-embedding-004`) and **chat model** (e.g., `gemini-1.5-pro-latest`).
- **Index include / exclude globs** controlling which markdown files are chunked.
- **Chunk size / overlap** tuning retrieval granularity.
- **System prompt, history window, and max context length** for chat behaviour.

## Usage

1. Launch the RAG chat view from the command palette (`AI Bridge: Open RAG Chat`).
2. Hit **New chat** to start a conversation or pick one from the sidebar.
3. Ask a question; the plugin will embed it, retrieve relevant notes, and query Gemini.
4. Use the navbar stats to monitor index health and click **Reindex** whenever your vault changes significantly.
5. Hover over citations to jump straight to the referenced note sections.
6. Collapse the sidebar for focus, or toggle it back to browse history.

### Summarising raw transcripts or notes

1. Open the Markdown note that contains your transcript.
2. Run the command palette entry **AI Bridge: Run Custom Prompt on Whole Note (replace whole note)** (or the ribbon/selection variants).
3. The plugin sends the note through the System Prompt + Custom Prompt Template (configured in settings) to produce structured meeting notes with sections such as _Summary_, _Key Discussion Points_, _Attendees_, and _Action Items_.
4. Review the generated note; metadata (title, project, tags, links) is normalised automatically, and the file can be moved into the appropriate `projects/<Project>/meetings/` folder if you enable project organisation.

## Development

- Source TypeScript lives under `src/`. Rollup builds to `main.js` for Obsidian.
- Run a dev build with hot watching:
  ```cmd
  npm run dev
  ```
- Rebuild the RAG index from within the chat UI after structural changes to your vault.

### Project Scripts

| Command        | Description                         |
| -------------- | ----------------------------------- |
| `npm run build` | Bundles the plugin for production. |
| `npm run dev`   | Starts Rollup in watch mode.       |
| `npm run lint`  | (Optional) lint sources if configured. |

## Roadmap Ideas

- File attachments / uploads for ad-hoc context.
- Automated transcript summarisation tools for faster note capture.
- Additional response actions (thumbs up/down, regenerate).
- Multi-provider support (OpenAI, Anthropic) with unified settings.
- Index diffing for faster incremental updates.

## License

This project is distributed under the MIT License. See `LICENSE` (add if missing) for details.
