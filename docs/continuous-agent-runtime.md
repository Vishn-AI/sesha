# Continuous Agent Runtime

This adds a persistent, model-driven engineering agent to VishnOps. Anthropic Messages API supplies reasoning; Vishn owns the persistent task queue, workspace boundary, tool execution and verification policy.

## Start

Requires Node.js 20+, an Anthropic API key and a trusted local checkout.

```bash
npm install
# macOS/Linux
export ANTHROPIC_API_KEY=your_key
node src/autonomy-server.js
# Windows PowerShell
$env:ANTHROPIC_API_KEY='your_key'
node src/autonomy-server.js
```

Open http://127.0.0.1:4180. Set `ANTHROPIC_MODEL` to override the default. Set `VISHN_AGENT_AUTOSTART=true` to resume the loop at startup. It checks for queued work every five minutes and wakes when a task is submitted.

## Capabilities

- Persistent objectives, attempts, reports, evidence and lessons in the existing JSON store.
- Repository inspection and source reading.
- Create or replace text files under `src/`, `public/`, `tests/`, `docs/`, `scripts/`, `research/` and `demo/`.
- Run only `npm test`, `npm run check`, `git diff --check` and `git status --short`.
- Anthropic web search when supported by the selected model/API account.
- Resume queued work after process restart.

## Boundaries

Binds to localhost only. Do not expose directly to the public internet. The agent cannot read environment files, Git internals, dependency directories or arbitrary paths. It cannot run arbitrary shell commands, install packages, deploy, send messages, make purchases or write to external business systems. A source-changing cycle must run a project check; inspect diffs before publishing. It does not guarantee revenue, customer acquisition, uninterrupted uptime or autonomous business management.

State is stored under the same JSON store (default `.vishn-data/state.json`). The scheduler runs in-process; use a process supervisor for restart-on-crash. Keep API keys in environment variables. Use a dedicated development checkout and never provide confidential customer records or secrets to the model.