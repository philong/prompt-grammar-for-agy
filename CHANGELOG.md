# Changelog

## Unreleased

- `model` and `review_model` now default to `gemini-helium-low` (was `gemini-4-hydrogen-low` and `gemini-4-hydrogen-medium`). It costs the same as Hydrogen and gives better results. A value you set yourself in `grammar.json` stays as it is.

## 1.0.1

- A model that answers twice in one reply, glued together (`{...}{...}`, as some local models do when they correct themselves), no longer fails the check with `JSON Parse error`: its last answer counts. Prose in braces around the answer is passed over too, and batch imports get the same handling.

## 1.0.0

Initial Antigravity plugin port of [claude-grammar](https://github.com/jaklimoff/claude-grammar) v1.7.0 (`prompt-grammar` / `Prompt Grammar`):

- Native Antigravity plugin layout (`plugin.json` with Marketplace metadata, root `hooks.json`, `skills/grammar/SKILL.md`, `assets/logo.png`, and zero-dependency Node/Bun bundles in `dist/`).
- Live prompt proofreading via unmodified `agy -p` by default (`allow_agy_cli: true`; set `false` to require an external endpoint; serialized via `agy-cli.lock` and throttled by `agy_min_interval_ms`, default `5000` ms, range `1000..300000`, defaulting `model` to `gemini-4-hydrogen-low` and `review_model` to `gemini-4-hydrogen-medium`) or any OpenAI-compatible `endpoint` (llama.cpp, LM Studio, OpenRouter, Google AI Studio).
- Six display modes: `reply` (default), `auto` (`statusline` in Antigravity CLI when installed, `reply` in IDE and Antigravity 2.0 Desktop), `async`, `system`, `statusline` (`dist/statusline.mjs`, 0 ms async ANSI colors, correction-only replacements and strikethrough removals, plus `/grammar statusline [install|uninstall]` with a file-existence guard on `statusLine.command`), and `user_markdown`.
- Full `/grammar` command suite (`help`, `on|off`, `natural`, `ignore`, `stats`, `review`, `ask` with session memory, `history`, `statusline`, and `config`), standalone CLI (`dist/cli.mjs`), and Antigravity transcript importer (`scripts/import-history.ts`, gating bulk `agy -p` runs behind `--allow-agy-cli` with `1` serial worker and `>= 2000` ms `--delay-ms` cooldown, default `5000` ms).
- Security and storage guardrails: auto-discover Antigravity plugin data directories when `$PLUGIN_DATA` is unset, block `.agents/grammar.json` from overriding `endpoint`, `endpoint_model`, `endpoint_key`, `allow_agy_cli`, or `agy_min_interval_ms`, and write `grammar.json` with `0600` permissions on POSIX.
