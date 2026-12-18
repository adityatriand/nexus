<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/nexus-logo-dark.svg" />
  <img src="public/nexus-logo-light.svg" alt="Nexus" width="300" />
</picture>

**A desktop coding agent that runs on free LLM APIs.**<br />
Reads your repo, proposes edits and commands you allow or deny, and switches between free providers when one hits its rate limit.

![Version](https://img.shields.io/badge/version-1.0.3-5b8cff)
![Platform](https://img.shields.io/badge/platform-macOS%2013.3%2B-0e1116)
![Tauri](https://img.shields.io/badge/Tauri-2-24c8db?logo=tauri&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178c6?logo=typescript&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-2024-000000?logo=rust&logoColor=white)

[Why](#why-nexus) · [Providers](#providers) · [Features](#features) · [Getting started](#getting-started) · [Development](#development) · [Release](#release) · [Architecture](#architecture)

</div>

---

## Why Nexus

- **Free to run.** Five providers give free API access, but each has small, changing limits. Nexus chains them: when one returns a rate limit or an error, the next one answers, and you keep working.
- **You approve every change.** The agent can read your project on its own. Every file edit shows a diff and waits for **Allow** / **Deny**, and every shell command waits too, unless you allowlisted that exact command.
- **Built for free models.** Small prompts, compact tools, exact-text edits, one repair try for broken tool calls, and a text tool protocol for models without native tool calling.
- **Your skills come along.** Reads `SKILL.md` folders and command `.md` files from `~/.nexus`, this project, and any folder you add. Built-in `small-edits` and `short-replies` apply on every action until you turn them off. `/brief`, `/ask`, `/fix`, `/review`, and `/locate` keep a single turn small. `AGENTS.md` is still added to the prompt.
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

Any other OpenAI-compatible endpoint can be added under **Providers › Add custom provider**. Limits change often, so they are editable in Settings, not hard-coded.

## Features

### App
| | |
| :-- | :-- |
| **Shortcuts** | ⌘N new session · ⌘K sessions · ⌘, settings · Esc stops the running turn |
| **Desktop only** | In a plain browser Nexus shows an "open the app" screen; keys, files and commands stay behind the Rust side |
| **Splash** | Animated launch: the N path draws, nodes pop in, the amber fallback node sends out a halo, the wordmark rises. Static with macOS Reduce Motion |
| **Brand theme** | Dark UI, Inter / Space Grotesk / JetBrains Mono bundled offline, shadcn/ui components |

### Providers & router
| | |
| :-- | :-- |
| **Keys** | Several keys per provider. Enter them in Settings or import one from a `.env` file; stored owner-only, masked in the UI, never sent to the webview |
| **Test & models** | One-click check per provider (connected / invalid key / rate-limited), live model list, reorder the chain |
| **Stream test** | Streams a reply from any provider with time to first token; Stop cancels mid-stream |
| **Fallback** | On a rate limit, try the next key for that model, then the provider's other free models, then the next provider. A 5xx or timeout skips the provider. Cooldown from `Retry-After`, else 60 s doubling to 10 min |
| **Budgets** | Per-provider RPM, daily and monthly counters; a provider over its limit is skipped until reset |
| **Router panel** | Chain state, last fallback and why, today's requests and fallbacks |
| **Custom providers** | Any OpenAI-compatible endpoint (https, or `http://localhost` for Ollama / LM Studio) joins the chain like a built-in |

### Agent
| | |
| :-- | :-- |
| **Tools** | `read_file`, `list_dir`, `search` (gitignore-aware), `edit_file` (exact text replace), `write_file`, `run_command`, `use_skill` |
| **Approvals** | Diff card with Allow / Allow edits this session / Deny + note; commands allowlisted by exact string only |
| **Sandbox** | Every path is resolved (symlinks too, dangling ones included) and must stay inside the open project; `.env` files are never read into a prompt |
| **Free-model tuning** | Context budgets with compaction, capped tool output, compact repo map, text tool protocol |
| **Skills & commands** | `/` menu over `~/.nexus`, `~/.claude` and project skills; `$ARGUMENTS` expansion |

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
| `pnpm clean` | Delete build output, `node_modules`, the Cargo target, and unused pnpm packages |
| `pnpm release` | Bump, commit, push, build the Apple Silicon DMG, upload it to Drive, then clean |
| `pnpm release --manual` | Same through the build, then copy `Nexus-macos-aarch64.dmg` into `~/Downloads` |
| `pnpm release --finish` | After that Drive file is replaced: write `version.txt`, then delete the build output |
| `pnpm release minor` | Bump the minor (or `major`) instead of the patch |

<details>
<summary><b>Gotchas worth knowing</b></summary>

- **Tauri versions:** the npm packages are pinned with `~` (`@tauri-apps/api ~2.12`, `plugin-dialog ~2.8`) because `tauri build` refuses a minor mismatch with the Rust crates. Bump both sides together.
- **Release profile:** `src-tauri/Cargo.toml` uses lumaread's profile (no `lto`, no `strip`). The generated profile produced broken proc-macro dylibs on this macOS ("mis-aligned LINKEDIT string pool").
- **shadcn CLI:** after `pnpm dlx shadcn@latest add <name>`, check the import is `@/lib/utils`. Once it wrote `from "cn"` and installed an unrelated npm package.
- **Groq user agent:** Groq is behind Cloudflare and answers `403 error code: 1010` to some default client user agents, so the client sends `User-Agent: Nexus/<version>`.
- **Streaming:** SSE bytes are buffered and decoded per whole line, so multi-byte characters split across network chunks stay intact.

</details>

## Release

`pnpm release` bumps the version, commits, pushes, and builds the Apple Silicon DMG. The bump writes the same number into `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and the README badge.

The upload uses rclone (`brew install rclone`), signed in once on this Mac as the remote `nexus`, rooted at the shared Drive folder **Nexus updates**. `pnpm release` overwrites `Nexus-macos-aarch64.dmg` and `version.txt` in that folder, so it stays one build in size and nothing is stored in the git repo. Replace the Drive file in place. A second copy gets a new id and breaks updates.

`--manual` leaves `version.txt` unchanged until `pnpm release --finish`, so installed apps are not offered the new version before the file exists.

Settings → About → Check for updates downloads that build, replaces `/Applications/Nexus.app`, runs `xattr -cr`, and reopens the app.

`pnpm release` finishes by running `pnpm clean`. That removes `node_modules`, `dist`, `release/`, `src-tauri/target`, the downloaded update, and the DMG copy in Downloads, then prunes pnpm packages no other project still uses. Keys and sessions stay in `~/Library/Application Support/com.nexus.app`. `pnpm install` restores dependencies.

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
