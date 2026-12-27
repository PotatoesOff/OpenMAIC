# Pi harness (kept from pi-agent-core 0.80.3)

`@earendil-works/pi-agent-core` 1.0 removed its experimental harness and now ships only
`Agent`, the agent loop and the proxy stream. Pi's replacement, `@earendil-works/pi-durable`,
is a different, still experimental API. OpenMAIC's workbench runner, classroom Director and
project lessons store their transcripts in Pi `Session` trees, compact them with Pi's
compaction and load skills with Pi's skill loader, so those pieces live here.

Source: [earendil-works/pi](https://github.com/earendil-works/pi) tag `v0.80.3`,
`packages/agent/src/harness/`, MIT (see `LICENSE.pi`).

Kept: `types.ts`, `messages.ts`, `session/` (session, in-memory repo and storage, uuid),
`compaction/` (compaction, utils), `skills.ts`, `system-prompt.ts`, `env/nodejs.ts`
(`NodeExecutionEnv`, imported from `@/lib/pi-harness/node`). Left out: `AgentHarness`, JSONL
storage, branch summaries, prompt templates, shell and truncate helpers.

Changes from the original:

- Imports point at `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai` 1.12, without
  `.ts` extensions; the `AgentHarness` type re-export is gone.
- `convertToLlm` keeps `system` messages: since pi-ai 0.86 the system prompt and tool
  declarations travel as transcript system messages, and dropping them would leave the model
  without its prompt.
- Formatted with the repository's Prettier settings.

The agent itself (`Agent`, the loop, `StreamFn`) comes from pi-agent-core 1.12.
