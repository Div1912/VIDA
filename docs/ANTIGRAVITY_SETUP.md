# VIDA — Antigravity setup and useful integrations

**Checked:** 7 December 2026 against official Google and tool-maintainer documentation. **Execution status:** nothing in this guide has been installed, authenticated or connected on the user's computer. Templates are documented configuration proposals; P0 must verify the installed Antigravity surface/version and actual tool behavior.

## 1. Load the project correctly

Extract the complete `VIDA/` directory and open it as the workspace root. If using an existing application repository, merge this package into its root while preserving existing files and instructions; do not overwrite an existing AGENTS.md without reviewing its content.

Current Antigravity discovers root `AGENTS.md` and keeps it active as plain Markdown. `GEMINI.md` is cumulative, so do not duplicate VIDA's instructions there. The included `.agents/rules/financial-changes.md` uses the documented `model_decision` trigger. In the IDE, inspect rules through the agent panel `…` → Customizations → Rules. Confirm discovery on the installed version. [A01, A02]

Use [PHASE_PROMPTS](../prompts/PHASE_PROMPTS.md) as ordinary prompt text. This package deliberately avoids requiring a workflow importer or custom skill installation. Google's older Markdown workflows are deprecated; plain prompts remain explicit and portable. [A03]

## 2. Recommended tool set

These are integrations to select for a task, not a bundle to keep active everywhere.

| Tool | VIDA use | When to enable | Verification before relying on it |
| --- | --- | --- | --- |
| Solana Developer MCP | Canonical Solana/program documentation | P0 and relevant Solana changes | Discover sources, retrieve the relevant official page, record date/version |
| Context7 MCP | Framework/library documentation | An unresolved library/API question | Confirm exact package and requested version; fall back to publisher docs if coverage differs |
| Native Antigravity browser | UI interaction, navigation, failure-state inspection | P2 onward, or a specific UI task | Confirm the available browser backend and exercise the actual local app |
| Serena MCP | Symbol/reference navigation in a growing repository | After there is enough code to justify it | Correct project, language tooling and a successful symbol lookup |
| Playwright MCP | Additional exploratory browser automation | Only when the native browser does not cover the task | Isolated browser, expected page and one harmless interaction |

The first two solve different documentation needs. Do not ask both the same question by default. Git plus STATUS/DECISIONS/EVIDENCE is the project memory; no additional memory service is required. Native terminal/Git operations are sufficient for ordinary local implementation.

## 3. MCP configuration location and connection proof

Google's current schema uses a `mcpServers` object. Workspace configuration is `.agents/mcp_config.json`; the Windows global path is `%USERPROFILE%\.gemini\config\mcp_config.json`. Remote Streamable HTTP uses `serverUrl` (or `url`), not `httpUrl`/`sseUrl`. In the IDE: agent panel `…` → MCP Servers → Manage MCP Servers → View raw config. App and CLI controls differ. [A04]

Merge only the chosen server entries into the actual existing configuration. Do not replace unrelated servers. Keep private credentials out of committed files. No active MCP configuration is shipped in this pack, so extraction alone launches no servers.

For every enabled tool record: configuration location, transport, tool/server version where available, exposed tool names, one successful read, and any failed permission or connection. A JSON parse or server appearing in a list is not a successful capability test.

### Solana documentation MCP — recommended for this project

The official server supports Streamable HTTP at the endpoint below without an API key. It provides documentation retrieval/search and a Rust program checker for Anchor/Pinocchio. [A05, A06] Start with documentation tools only:

```json
{
  "mcpServers": {
    "solana-docs": {
      "serverUrl": "https://mcp.solana.com/mcp",
      "enabledTools": [
        "list_sections",
        "get_documentation",
        "Solana_Documentation_Search"
      ]
    }
  }
}
```

This combines Solana's published endpoint/tool names with Google's documented tool filter; it has not been connected here. Test `list_sections`, then retrieve one relevant source. Use current canonical documentation to resolve unknowns, and retain a version-specific note instead of rediscovering it every turn.

The optional `program_autofixer` may assist relevant Rust review later. Review suggestions against VIDA's contracts and tests; it is not a security audit or permission to make unrelated changes. Do not create an unbounded “keep fixing until the tool is happy” loop. Never send secrets with code or logs.

### Context7 — general library documentation

Context7 documents Antigravity setup and an OAuth endpoint. Google documents native MCP OAuth. This proposed combination avoids putting an API key in the repository: [A04, A07]

```json
{
  "mcpServers": {
    "context7": {
      "serverUrl": "https://mcp.context7.com/mcp/oauth"
    }
  }
}
```

Complete authentication in the actual client and verify its documentation tools. Context7 version selection can return the closest available version. It cannot establish that VIDA's exact installed wallet/SDK combination interoperates. [A07, A08]

Use it for an unresolved API or dependency change. Save the answer's package/version/source in the dependency record. Do not mandate a lookup for every edit. If authentication or coverage fails, continue with the official publisher's documentation; an optional MCP is not a phase blocker.

### Serena — add when code navigation warrants it

The maintainer recommends an installed `serena-agent` release managed by `uv`, with language-specific prerequisites. Its current installation example uses Python 3.13. Select and record a tested release during actual setup rather than installing from moving Git HEAD on every launch. [A09]

After installation, a project-specific template is:

```json
{
  "mcpServers": {
    "serena": {
      "command": "serena",
      "args": [
        "start-mcp-server",
        "--context=antigravity",
        "--project",
        "C:/src/VIDA"
      ]
    }
  }
}
```

**Replace the example path.** Use the verified absolute executable path if the desktop client cannot find `serena`. The `antigravity` context is documented. Serena has a stateful active project; use separate instances for separate worktrees rather than changing a shared server under concurrent agents. [A10, A11]

Use symbol/reference queries on the relevant module. STATUS remains the handoff record; do not recreate all VIDA decisions in a second memory system. If Serena is unavailable, targeted `rg` and normal editor navigation remain valid.

### Browser tooling — native first, optional Playwright MCP

Antigravity's browser can inspect a running app, console/network failures and layouts. Its setup and availability vary by App/IDE/CLI, version and account. Confirm the actual backend instead of assuming one surface's instructions apply to all. [A12]

Microsoft documents Playwright MCP support for Antigravity, Node.js 20+ and an isolated-profile option. [A13] Optional Windows template:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "cmd",
      "args": [
        "/c",
        "npx",
        "-y",
        "@playwright/mcp@<VERIFIED_VERSION>",
        "--isolated"
      ]
    }
  }
}
```

**Do not run this with the placeholder unchanged.** Resolve and pin the tested package release first. `cmd /c` is the Windows launcher adaptation; macOS/Linux use their verified executable path and omit that wrapper. Use a dedicated test profile/account, not a valuable wallet session.

Browser MCP exploration and committed Playwright regression tests are separate. Preserve normal executable tests in the application. Neither a browser click nor a screenshot proves wallet signing, chain confirmation or payout.

## 4. Work without repeated repository analysis

The following is VIDA's chosen operating method, not a promise about model behavior:

1. One implementation owner reads AGENTS and the compact STATUS. A new project reads product/decisions once and records the useful map.
2. Select one active phase task and its acceptance criteria. Read only relevant contracts, source and recent diffs.
3. Resolve a specific unknown with native tools or one relevant integration. Record the answer if durable.
4. Implement a bounded change; use a reviewer or disjoint parallel task when useful. One owner controls shared contracts and dependencies.
5. Verify the normal user path and material adverse states. Record command, discovered test count, environment and limits.
6. Checkpoint STATUS before a fresh conversation or compaction. Resume from that state; do not ask the agent to analyze everything again.

Antigravity's context documentation recommends a small working set and on-demand reference reads. Automatic compaction does not preserve every detail; use repository checkpoints. Explicit compact/context commands vary by surface, so verify them before prescribing a slash command. [A14]

Useful reasoning remains necessary. The aim is to eliminate repeated discovery, contradictory decisions and unproductive retries—not to make the agent stop checking money, permissions or changed evidence.

## 5. Setup acceptance

P0 may proceed without optional MCPs. Its setup record should establish:

- Correct workspace and existing instructions preserved; root AGENTS actually loaded.
- Actual OS, Antigravity surface/version and available runtimes recorded.
- Only needed integrations enabled; chosen documentation lookup works or an official-doc fallback is recorded.
- No repository secrets, duplicate instruction copies or invented compatibility claims.
- Startup/phase prompt selected and STATUS points to one next action.

## Primary sources

- **A01:** [Google — rules](https://antigravity.google/docs/rules/)
- **A02:** [Google — customization discovery](https://antigravity.google/docs/customization-discovery/)
- **A03:** [Google — workflows migration](https://antigravity.google/docs/migration/workflows-to-skills/)
- **A04:** [Google — MCP configuration](https://antigravity.google/docs/mcp/)
- **A05:** [Solana Developer MCP](https://mcp.solana.com/)
- **A06:** [Solana — build with AI agents](https://solana.com/developers/docs/intro/coding-with-agents)
- **A07:** [Context7 — MCP clients](https://context7.com/docs/resources/all-clients)
- **A08:** [Context7 — installation](https://context7.com/docs/installation)
- **A09:** [Serena — installation](https://oraios.github.io/serena/02-usage/010_installation.html)
- **A10:** [Serena — running](https://oraios.github.io/serena/02-usage/020_running.html)
- **A11:** [Serena — clients](https://oraios.github.io/serena/02-usage/030_clients.html)
- **A12:** [Google — browser](https://antigravity.google/docs/browser/)
- **A13:** [Microsoft — Playwright MCP](https://github.com/microsoft/playwright-mcp/blob/main/README.md)
- **A14:** [Google — context and tokens](https://antigravity.google/docs/learn/context-and-tokens/)
