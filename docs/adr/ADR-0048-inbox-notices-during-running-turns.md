---
id: ADR-0048
type: adr
title: Give a running session time to receive mail naturally before steering it
status: accepted
visibility: public
date: 2026-12-10
summary: Prefer natural delivery for five seconds, then offer pending inbox summaries to the current turn and track each message from arrival to body read.
scope: ["src/sessions/**", "src/toolset/**", "src/providers/**", "src/i18n/**"]
tags: []
supersedes: []
superseded_by:
---

## Context

The delivery opportunities in ADR-0036 can be far apart while a session uses its provider's built-in tools. The sender knows a message entered the inbox before the recipient's timeline shows it.

## Options

- Waiting for an app tool result, user input or the end of the turn can leave a working agent unaware of mail for minutes.
- Steering immediately on each arrival can interrupt a prompt about to receive the same information with its next tool result.
- A short grace period lets normal delivery win and bounds the wait before an active notification is attempted.

## Decision

The host counts five seconds from the oldest pending message. New arrivals can share its batch. If an app tool or user input carries the summary first, the host omits it from the steer. Otherwise the host offers up to twenty summaries to the active turn through its adapter. Open questions and approvals defer steering. A refusal leaves the batch eligible for a natural opportunity or the idle wake from ADR-0047.

The recipient sees each message on arrival. Its row advances when the app has delivered the summary and when the recipient fetches the body. A sender's busy receipt reports that the message is pending. Provider input must preserve the source of the summary and keep it separate from user-authored text.

## Consequences

The deadline governs when the app offers the notice. Each provider controls when it consumes active input. Native acknowledgements and app tool results settle delivery by message ID. The persisted inbox supplies the message state when a session is reopened.
