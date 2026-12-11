---
id: ADR-0049
type: adr
title: Read subscription limits through each provider's account interface or quota command
status: accepted
visibility: public
date: 2026-12-11
summary: Each adapter reads subscription limits through its provider's structured interface, using a bounded CLI command for Antigravity and unified Grok Build while Accounts retains its refresh and cache policy
scope: ["src/accounts/**", "src/providers/**", "src/sessions/main/provider.ts", "src/app/**"]
tags: []
supersedes: [ADR-0017]
superseded_by:
---

## Context

Antigravity exposes model-group quotas through CLI commands. Unified Grok Build can report a plan's usage and reset through a standalone command even while a session is open. Older Grok builds expose billing through ACP. The adapter knows which executable is serving the account and how that version reports its limits.

## Options

- Reusing an existing agent process avoids an extra launch wherever its protocol provides the data. Some quota reports are available only through a separate CLI invocation.
- Running the selected provider's built-in quota command gives the adapter structured account data using the provider's own sign-in. A session-specific token or cost report measures a different quantity. Parsing terminal screens would depend on text formatting, and calling private web endpoints would require handling credentials.

## Decision

The accounts module owns the refresh schedule, cache and presentation. Each adapter owns sign-in detection and its subscription quota source. Reuse a running process where the protocol supports the account query. For a standalone quota command, launch the selected executable in a temporary directory with bounded output and time, and stop outstanding queries when the provider closes.

| Provider | Sign-in and subscription limits |
|---|---|
| Claude Code | Read the CLI's structured sign-in status. Use the Agent SDK's experimental usage call and the rate-limit events received during turns. |
| Codex | Read the app-server account and rate-limit methods and receive its updates. A user-confirmed reset spends a reset credit through the app-server. |
| Grok Build | Read sign-in through ACP. Legacy versions use ACP billing. On unified 2.x, run `grok usage --json` without a session ID to read the plan's period, percentage and next reset. |
| Antigravity | Read sign-in and subscription tier through ACP. Run `agy usage --json` on 1.5.22 and newer, or the built-in `agy -p /usage --output-format json` on earlier supported releases. |

Read accounts shortly after startup and after sign-in changes. Refresh stale usage when Accounts opens, every five minutes while it stays open, and after a reset. Apply usage updates from running turns as they arrive. Persist the windows, reset information and read time in the app's own data. A window can have a percentage, a remaining count, or only a reset time. A failed read leaves the previous reading available with its age and the problem.

## Consequences

The account panel and session notices can use one model across CLI generations. The adapters must check the commands, output shapes and version boundaries when provider releases change. Missing or invalid amounts must preserve independently reported fields such as the reset time. A percentage can be derived from a reported spend and limit only when both apply to the same period.
