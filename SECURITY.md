# Security

Report security issues privately via GitHub Security Advisories on `philong/prompt-grammar-for-agy`.

- `agy -p` invocation is disabled by default (`allow_agy_cli: false`) for Antigravity consumer ToS compliance, and when enabled is serialized with a cross-process lock and throttled by `agy_min_interval_ms` (`5000` ms default).
- Prefer setting `PROMPT_GRAMMAR_ENDPOINT_KEY` in your environment instead of storing API keys in `~/.gemini/config/grammar.json`.
- Project-level `.agents/grammar.json` files cannot override global `endpoint`, `endpoint_model`, `endpoint_key`, `allow_agy_cli`, or `agy_min_interval_ms` settings, and `~/.gemini/config/grammar.json` is written with `0600` permissions on POSIX.
- All nested `agy -p` calls run in an isolated empty temporary directory with `--disable-slash-commands` and `PROMPT_GRAMMAR_INTERNAL=1`.
