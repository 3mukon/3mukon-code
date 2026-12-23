---
id: ADR-0050
type: adr
title: Separate static HTML file previews from interactive browser tabs
status: accepted
visibility: public
date: 2026-12-22
summary: File views render HTML without scripts, while agents can open a self-contained interactive document in a dedicated offline browser tab
scope: ["src/files/**", "src/browser/**", "src/app/main/browser-automation.ts", "src/app/main/index.ts", "src/app/main/window.ts", "src/app/preload/index.ts", "src/app/shared/bridge.ts", "src/app/renderer/app.tsx", "src/app/renderer/index.html", "src/panels/renderer/panel-area.tsx", "src/sessions/shared/automation.ts", "src/sessions/shared/browser-address.ts", "src/sessions/renderer/automation-labels.ts", "src/toolset/**", "src/i18n/catalogs/**", "tests/contracts/embedded-browser.test.ts", "tests/smoke/**"]
tags: []
supersedes: []
superseded_by:
---

## Context

A report needs its layout and an editable source. A prototype may build that layout with JavaScript and respond to clicks. Opening a file in the editor must preserve unsaved changes and keep the passive rendering contract of ADR-0018. Agents already decide when a task needs a browser and when to present the result (ADR-0024, ADR-0026).

## Options

- Running scripts on every file open would execute code on a tree selection, link preview or file presentation. Inspecting markup cannot tell whether a script is essential to the task.
- Loading a filesystem URL in a normal browser tab would give the page a filesystem location and could mix a local document with shared browser state. Serving a folder over HTTP would also make other files addressable.
- Two explicit routes let a file remain editable and give an interactive document the browser's existing controls, isolation and lifetime.

## Decision

Keep the choice in the tools. A file item uses a sandboxed frame with an opaque origin so the document's styles stay local. The renderer supplies the editor text or a confirmed snapshot and only the images that view may read. The app handles its shortcuts in the parent window. The preview has no scripts or bridge. The other rendered formats keep ADR-0018's renderers.

For an interactive page, `browser_open` accepts a file in place of a web address. Apply both the file pick and script policies in the second step of ADR-0045. The tab has its own offline partition, separate even from the session's other tabs with sharing `none`. A private address serves a single saved snapshot. The page can use inline scripts, form events and temporary storage. The tab keeps ADR-0024's ownership and presentation lifecycle. Only a fully cleared partition may serve another local tab.

Keep ADR-0045's replay rule. Automatically opening a new snapshot on every identical call would turn retries into new tabs. A settled replay tells the agent how to request a fresh snapshot.

## Consequences

An agent can inspect an interactive document in the background and present it with its state intact. Reload starts the same snapshot from scratch. A deliberate reopen after an edit takes a new `actionId` within the same turn. A page that depends on a server or separate scripts needs its running HTTP or HTTPS address.
