<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/nexus-logo-dark.svg" />
  <img src="public/nexus-logo-light.svg" alt="Nexus" width="300" />
</picture>

**A desktop coding agent that runs on free LLM APIs.**<br />
Reads your repo, proposes edits and commands you allow or deny, and switches between free providers when one hits its rate limit.

![Version](https://img.shields.io/badge/version-0.1.0-5b8cff)
![Status](https://img.shields.io/badge/status-phase%201%20of%206-f5a524)
![Platform](https://img.shields.io/badge/platform-macOS%2013.3%2B-0e1116)
![Tauri](https://img.shields.io/badge/Tauri-2-24c8db?logo=tauri&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178c6?logo=typescript&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-2024-000000?logo=rust&logoColor=white)

[Why](#why-nexus) · [Providers](#providers) · [Features](#features) · [Getting started](#getting-started) · [Development](#development) · [Architecture](#architecture) · [Roadmap](#roadmap)

</div>

---

## Why Nexus

- **Free to run.** Five providers give free API access, but each has small, changing limits. Nexus chains them: when one returns a rate limit or an error, the next one answers, and you keep working.
- **You approve every change.** The agent can read your project on its own. Every file edit shows a diff and waits for **Allow** / **Deny**, and every shell command waits too, unless you allowlisted that exact command.
- **Built for free models.** Small prompts, compact tools, exact-text edits, one repair try for broken tool calls, and a text tool protocol for models without native tool calling.
- **Your skills come along.** Reads Claude Code–style `SKILL.md` folders, `commands/*.md` and `AGENTS.md`, and runs them as `/slash` commands.
- **Local only.** Keys, sessions and logs stay on your Mac. No accounts, no servers, no telemetry.

> [!IMPORTANT]
> API keys are stored in a plain local file (`~/Library/Application Support/com.nexus.app/config.json`, owner-only permissions, **not encrypted**). They never reach the webview or the logs.

## Providers

Tested with real calls on 2026-12-14 (chat + a native tool call on each default model):

| Provider | Default model | Free tier | Tool calling |
| :-- | :-- | :-- | :-- |
| **Groq** | `openai/gpt-oss-120b` | Free, per-model RPM/RPD limits | ✅ |
| **Cloudflare Workers AI** | `@cf/openai/gpt-oss-120b` | 10k neurons/day; needs account ID + "Workers AI" token | ✅ |
| **Gemini** (AI Studio) | `gemini-3.5-flash` | Free tier, limits per project | ✅ |
| **Z.ai** | `glm-4.7-flash` | Only `*-flash` models are free (they are not in `/models`) | ✅ |
| **Cohere** | `command-a-03-2025` | Trial key: 1,000 calls/month, 20 RPM | ✅ |

Any other OpenAI-compatible endpoint can be added as a custom provider. Limits change often, so they are editable in Settings, not hard-coded.

## Features

✅ done · 🚧 planned (phase)

### App
| | |
| :-- | :-- |
| ✅ **Desktop only** | In a plain browser Nexus shows an "open the app" screen; keys, files and commands stay behind the Rust side |
| ✅ **Splash** | Animated launch: the N path draws, nodes pop in, the amber fallback node sends out a halo, the wordmark rises. Static with macOS Reduce Motion |
| ✅ **Brand theme** | Dark UI, Inter / Space Grotesk / JetBrains Mono bundled offline, shadcn/ui components |

### Providers & router
| | |
| :-- | :-- |
| ✅ **Keys** | Enter in Settings or import once from a `.env` file; stored owner-only, masked in the UI, never sent to the webview |
| ✅ **Test & models** | One-click check per provider (connected / invalid key / rate-limited), live model list, reorder the chain |
| ✅ **Stream test** | Streams a reply from any provider with time to first token; Stop cancels mid-stream |
| 🚧 **Fallback** (P2) | Ordered chain; falls back on 429, 5xx, timeout or broken tool call; cooldown from `Retry-After`, else 60 s doubling to 10 min |
| 🚧 **Budgets** (P2) | Per-provider RPM, daily and monthly counters; a provider over its limit is skipped until reset |
| 🚧 **Router panel** (P2) | Chain state, last fallback and why, today's requests and tokens |

### Agent
| | |
| :-- | :-- |
| 🚧 **Tools** (P3) | `read_file`, `list_dir`, `search` (gitignore-aware), `edit_file` (exact text replace), `write_file`, `run_command`, `use_skill` |
| 🚧 **Approvals** (P3) | Diff card with Allow / Allow edits this session / Deny + note; commands allowlisted by exact string only |
| 🚧 **Sandbox** (P3) | Every path is resolved (symlinks too) and must stay inside the open project |
| 🚧 **Free-model tuning** (P4) | Context budgets with compaction, capped tool output, compact repo map, text tool protocol |
| 🚧 **Skills & commands** (P5) | `/` menu over `~/.nexus`, `~/.claude` and project skills; `$ARGUMENTS` expansion |

## Getting started

### Prerequisites

| Tool | For |
| :-- | :-- |
| [Node.js](https://nodejs.org) 22+ and [pnpm](https://pnpm.io) | web build, tests |
| [Rust](https://rustup.rs) and the [Tauri 2 prerequisites](https://tauri.app/start/prerequisites/) | desktop app |

### Install

```sh
git clone https://github.com/adityatriand/nexus.git
cd nexus
pnpm install
pnpm tauri dev
```

## Development

| Command | What it does |
| :-- | :-- |
| `pnpm tauri dev` | Desktop dev window (Vite on port 1420) |
| `pnpm build` | Type-check + web build |
| `pnpm test` | Unit tests (Vitest) |
| `pnpm check` | `tsc` + Vitest + `cargo test` |
| `NEXUS_ENV=~/.llm.env cargo test live_providers -- --ignored --nocapture` | (in `src-tauri/`) live check of every provider with a key: Test, models, streaming. Prints statuses only, never keys. `NEXUS_CF_ACCOUNT=<id>` adds the Cloudflare account ID |
| `pnpm tauri build --bundles dmg` | Release DMG in `src-tauri/target/release/bundle/dmg/` |
| `pnpm tauri icon <svg>` | Regenerate app icons |

<details>
<summary><b>Gotchas worth knowing</b></summary>

- **Tauri versions:** the npm packages are pinned with `~` (`@tauri-apps/api ~2.12`, `plugin-dialog ~2.8`) because `tauri build` refuses a minor mismatch with the Rust crates. Bump both sides together.
- **Release profile:** `src-tauri/Cargo.toml` uses lumaread's profile (no `lto`, no `strip`). The generated profile produced broken proc-macro dylibs on this macOS ("mis-aligned LINKEDIT string pool").
- **shadcn CLI:** after `pnpm dlx shadcn@latest add <name>`, check the import is `@/lib/utils`. Once it wrote `from "cn"` and installed an unrelated npm package.
- **Groq user agent:** Groq is behind Cloudflare and answers `403 error code: 1010` to some default client user agents, so the client sends `User-Agent: Nexus/<version>`.
- **Streaming:** SSE bytes are buffered and decoded per whole line, so multi-byte characters split across network chunks stay intact.

</details>

## Architecture

```mermaid
flowchart LR
  subgraph Webview["Webview (React)"]
    UI["Workspace · Settings"] --> AG["Agent loop"]
    AG --> RT["Router"]
    AG --> AP["Approvals"]
  end
  subgraph Rust["Tauri core (Rust)"]
    CFG["config.json (keys)"]
    LLM["HTTP + SSE client"]
    FS["fs tools + path guard"]
    CMD["commands"]
  end
  RT -- IPC --> LLM
  AP -- IPC --> FS
  AP -- IPC --> CMD
  LLM -- HTTPS --> P[("Groq · Cloudflare · Gemini · Z.ai · Cohere")]
```

The Rust side owns everything sensitive (keys, provider calls, file and shell access). The webview owns the agent loop, router and UI, and never sees a raw key. The CSP blocks the webview from making network calls of its own.

<details>
<summary><b>Project layout</b></summary>

```
src/main.tsx              desktop-only gate
src/lib/tauri.ts          typed wrappers for every Rust command
src/features/providers/   Providers page, provider card, stream test
src-tauri/src/config.rs   config.json (0600), defaults, masking, .env import
src-tauri/src/llm.rs      HTTP client, SSE streaming, models, test, cancel
src/App.tsx               app shell (splash, then workspace)
src/components/Splash.tsx animated launch screen
src/components/ui/        shadcn/ui components
src/index.css             brand tokens, fonts, splash keyframes
src-tauri/                Rust core, CSP, capabilities, icons
public/                   logos
```

Full design: PRD, TRD and PLAN live in the monorepo at `others/docs/new-feature/nexus/`.

</details>

## Roadmap

| Phase | Scope | Status |
| :-- | :-- | :-- |
| 0 | Scaffold, brand theme, icons, splash, DMG | ✅ |
| 1 | Config file, providers, `.env` import, streaming client | ✅ |
| 2 | Router with fallback + plain chat | 🚧 |
| 3 | Agent tools, path sandbox, approvals | 🚧 |
| 4 | Free-model tuning | 🚧 |
| 5 | Skills & slash commands | 🚧 |
| 6 | Custom providers, shortcuts, v1.0 DMG | 🚧 |

## Credits

| Component | By | Licence |
| :-- | :-- | :-- |
| App shell | Tauri | MIT / Apache-2.0 |
| UI components | shadcn/ui, Radix | MIT |
| Icons | Lucide | ISC |
| Typefaces | Inter, Space Grotesk, JetBrains Mono | SIL OFL 1.1 |

## License

No license has been chosen yet, so all rights are reserved until a `LICENSE` file is added. The third-party components above keep their own licences.

<div align="center">
<sub>© 2026 Aditya Tri Ananda</sub>
</div>
