---
id: ADR-0047
type: adr
title: Resume unarchived inbox recipients to deliver pending notices
status: accepted
visibility: public
date: 2026-12-04
summary: An incoming inbox message or child report resumes its unarchived recipient under its saved settings, and startup recovers pending deliveries from the same inbox.
scope: ["src/sessions/**", "src/toolset/**", "src/app/**"]
tags: []
supersedes: []
superseded_by:
---

## Context

An inbox persists across app runs. A closed recipient can stay on the Sessions list indefinitely, so storing the message gives its sender no assurance that the recipient will run again. ADR-0036 defines how a running agent receives a summary, and ADR-0042 uses the same path for reports about a child.

## Options

- Wait for the user to resume the session. This requires a user to relay the work whenever the provider process has stopped.
- Let only a parent resume its own children. This leaves messages between peers and reports from children waiting on a closed parent.
- Resume any unarchived recipient with pending notices. The Sessions list already identifies the intended recipients and the inbox records which notices still need delivery.

## Decision

On new mail, the host resumes a closed recipient in its saved provider session, folder and settings. It uses the same context-only turn as it uses to wake an idle recipient. The same rule applies to saved, untold notices at startup and on unarchiving. The host shares an in-progress resumption with other sends, respects the concurrent child limit and cancels an automatic resumption if the session is archived, removed or the app quits.

A send receipt describes the state at the time of the call. Queuing confirms that the message entered the inbox. Notification confirms the provider accepted the summary. Reading the body is a separate action.

## Consequences

- Incoming work can start a provider process and consume a model turn without the user opening a panel.
- An untold summary survives a failed resumption. Sessions with no pending notices can keep showing their history with the provider closed.
