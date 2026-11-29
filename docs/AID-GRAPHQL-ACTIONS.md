# AI Dungeon GraphQL Story Stream & Actions Reference

> Live-verified against `https://api.aidungeon.com/graphql` (schema introspection across all 298 `Mutation` fields + empirical probes on ephemeral draft scenarios/adventures).

This document records how AI Dungeon stores, paginates, edits, soft-deletes, restores, and appends story actions (`Action` records) in an `Adventure`, and what those mechanics mean for **Schemanix VFS** (`@schemanix/driver-aid`) and any **Enhanced Story Editor** tooling.

---

## 1. Core Mental Model

An AI Dungeon adventure's story stream is **not** a single document, nor is it a linked list of UUIDs that supports mid-stream insertion. Instead, it is an **append-only, 0-indexed slot array** per adventure:

1. **Sequential Permanent IDs (`"0"`, `"1"`, `"2"`, …):**
   - Every `Action.id` is a 0-based sequential integer serialized as a GraphQL `ID` string (`"0"`, `"1"`, `"2"`, …), scoped to that adventure.
   - **IDs never renumber or shift.** Soft-deleting or clearing a middle action never changes the `id` of earlier or later actions, and future turns strictly increment from the highest previously allocated index.
2. **Strict Separation Between Append and Edit:**
   - **Appending new slots** only happens through the turn-execution pipeline (`actionRequest` or `addAction`), which runs scripts + LLM inference.
   - **Editing, erasing, undoing, and redoing** all go through a single bulk-patch mutation (`updateActions`), which can mutate `text`, `imageText`, `imageUrl`, and `undoneAt` on existing slots, but **cannot** create new slots or change an existing slot's `type`.

---

## 2. GraphQL Data Structures

### `Action` Object Type

```graphql
type Action {
  id: ID                  # Sequential 0-based string per adventure: "0", "1", "2", ...
  type: String            # "start", "do", "say", "story", "continue", "see"
  text: String            # Raw action text (e.g. "\n> You look around.\n" for "do")
  userId: String
  adventureId: String     # Internal numeric adventure ID (NOT shortId!)
  decisionId: String
  imageUrl: String
  visualGenerationId: String
  shareUrl: String
  imageText: String
  createdAt: DateTime
  updatedAt: DateTime
  deletedAt: DateTime
  undoneAt: DateTime      # Non-null ISO timestamp when erased / undone; null when active
  logId: String
  storyTransition: StoryTransition # Prologue | Interlude | Epilogue
  fallbackAiVersion: String
}
```

> **Important ID Distinction:** While metadata queries like `adventure(shortId: ...)` use the alphanumeric `shortId` (e.g. `"SZ1zBOCRiLjj"`), **all action mutations (`actionRequest`, `addAction`, `updateActions`, `checkActionRequest`) require `adventureId` as the internal numeric ID string** (e.g. `"221336533"` from `adventure.id`).

---

## 3. Reading the Story Stream (`Adventure` Fields)

`Adventure` exposes three ways to read actions, and **they do not filter `undoneAt` the same way**:

| Field | Signature | Includes `undoneAt != null`? | Purpose |
| :--- | :--- | :--- | :--- |
| `actionCount` | `Int!` | **No** (counts active actions only) | Active visible action count; decrements on undo/erase and increments on restore. |
| `actionWindow` | `actionWindow(actionId: String, limit: Int, offset: Int, desc: Boolean): [Action!]!` | **Yes** (retains undone slots in place) | Raw recent/window slice including undone entries (allows client undo/redo state inspection). |
| `read` | `read(offset: Int, pageSize: Int): ActionConnection!` | **No** (omits `undoneAt != null` records) | Clean active story stream (`read.actions.length === actionCount` for full range). |
| `readBatches` | `readBatches(lastBatch: Int, actionsNeeded: Int, startFromEnd: Boolean, batchNumbers: [Int!]): ActionBatchConnection!` | Paginated batch loader | Chunked history loader used by the web client as the user scrolls upward (`latestBatchNumber`, `actionBatchInformation`). |

---

## 4. Writing to the Story Stream (All Available Mutations)

Out of all 298 mutations in AI Dungeon's GraphQL schema, **only three** write to `Action` records:

### 4.1 `updateActions` — Edit, Erase, Undo, Redo, & Bulk Patch

```graphql
mutation UpdateActions($input: UpdateActionsInput!) {
  updateActions(input: $input) {
    code
    success
    message
    adventure {
      id
      shortId
      actionCount
    }
  }
}

input UpdateActionsInput {
  adventureId: String                           # Internal numeric adventure.id
  actions: [ActionStub!]!                       # 1 or more existing action patches
  key: String                                   # Optional idempotency UUID
  expectedActionRevision: ActionRevisionInput   # Optional optimistic concurrency guard
}

input ActionStub {
  id: String!          # Existing sequential slot ID ("0", "1", ...)
  text: String!        # Required even when only toggling undoneAt!
  imageText: String
  imageUrl: String
  undoneAt: DateTime   # Set ISO timestamp to soft-delete/undo; set null to restore/redo
}

input ActionRevisionInput {
  actionId: String!
  updatedAt: DateTime!
}
```

**Key Properties of `updateActions`:**
- **Atomic multi-action batching:** Accepts an array `[ActionStub!]!`, so multiple existing actions can be edited, soft-deleted, or restored in a single GraphQL round-trip.
- **`type` is immutable:** `ActionStub` has no `type` field. A `"do"` slot remains `"do"`, `"say"` remains `"say"`, and `"story"` / `"continue"` remain `"story"` / `"continue"`.
- **Cannot insert or append new IDs:** Passing a non-existent `id` (e.g. `"19"` when max ID is `"9"`) fails atomically with:
  ```json
  {
    "code": 500,
    "success": false,
    "message": "Actions out of sync: expected 1 actions, found 0"
  }
  ```

---

### 4.2 `actionRequest` + `checkActionRequest` — Modern Async Gameplay Pipeline

```graphql
mutation ActionRequest($input: ActionRequestInput!) {
  actionRequest(input: $input) {
    success
    message
    errorContext
  }
}

mutation CheckActionRequest($input: CheckActionRequestInput!) {
  checkActionRequest(input: $input) {
    success
    message
    code
    isProcessing
    processingState
  }
}

input ActionRequestInput {
  adventureId: String
  type: String                         # "do" | "say" | "story" | "continue" | "see" | "retry"
  key: String                          # Client-generated UUID used to poll checkActionRequest
  classicStoryStreamingEnabled: Boolean
  text: String
  generationGuidance: String
  reuseOriginalGuidance: Boolean
  characterName: String
  choicesMode: Boolean
  lengthOverride: Int
  retryActionId: String
  cachedOutput: String
  dedupEnabled: Boolean
  dedupNgramLength: Int
  dedupOverlapRatio: Int
  dedupMinSourceHits: Int
}
```

- Returns immediately (~50–150 ms) with `{ success: true }` while the backend runs `onInput` -> `onModelContext` -> LLM inference -> `onOutput` asynchronously; poll `checkActionRequest({ adventureId, key })` until `isProcessing === false` (`processingState === "idle"`), or subscribe via WebSocket streaming in the browser.
- **`type: "do"`, `"say"`, and `"story"` vs. `type: "continue"`:**
  - `do`, `say`, and `story` always execute all **3 hooks** (`onInput` -> `onModelContext` -> `onOutput`) and allocate **2 slots** (`#N` for the input, `#N+1` as `type: "continue"` for the AI response).
  - Standard **`Continue`** (`{ type: "continue" }` or `{ type: "continue", text: "" }`) **skips `onInput` completely**, runs **only 2 hooks** (`onModelContext` -> `onOutput`), sends **no user prompt** beyond the assembled context (`Recent Story:` + configured Memory / AI Instructions / Story Cards / Author's Note), and appends **only 1 slot** (`#N`, `type: "continue"`). *(If non-empty `text` is passed with `type: "continue"`, it reverts to 2-slot behavior like `"story"`, running `onInput` and creating two `"continue"` slots.)*
- `type: "undo"` and `type: "redo"` are **not** valid `actionRequest` types—both fail immediately with `Unsupported action type undo.` / `Unsupported action type redo.` (`errorContext.code = "user_input_error"`). Undo and redo are performed via `updateActions` (`undoneAt`).

---

### 4.3 `addAction` — Legacy Synchronous Turn Mutation

```graphql
mutation AddAction($input: ActionInput!) {
  addAction(input: $input) {
    code
    success
    message
    errorContext
    actionResponse {
      returnedInput
      historyOnly
      actionInput { id type text }
      action { id type text }
    }
  }
}

input ActionInput {
  adventureId: String!
  type: String
  text: String
  characterName: String
  choicesMode: Boolean
  lengthOverride: Int
  skipRetryLink: Boolean
}
```

- **Still active on the live API**, blocking synchronously (~4.8–5.0 s) until the turn finishes.
- Returns `actionResponse.historyOnly: true` with `actionInput: null, action: null`, so callers must still re-query `adventure` (`read` / `actionWindow`) to read the newly appended actions.
- Runs the exact same LLM turn pipeline as `actionRequest` (appending both the player's action `#N` and the AI's `"continue"` response `#N+1`).

---

## 5. Summary of Empirical Probe Findings

All behaviors below were verified live against ephemeral draft scenarios/adventures:

| Operation Tested | GraphQL Call | Observed Backend Result |
| :--- | :--- | :--- |
| **Spawn new adventure** | `playAdventure(scenarioShortId, { viewPublished: false })` | Requires a valid `scenarioShortId` (`null` fails with `"Scenario not found."`). Creates `id="0"` (`type="start"`, prompt) and `id="1"` (`type="continue"`, initial AI response) when prompt triggers generation, or `id="0"` alone depending on scenario setup. |
| **Clear action text to `""`** | `updateActions` `{ id: "1", text: "" }` | **Does NOT delete the record.** Slot `"1"` stays active in both `actionWindow` and `read.actions` with `text: ""`, `deletedAt: null`, `undoneAt: null`. `actionCount` does not change; surrounding IDs do not change. |
| **Clear `"do"` action text to `"   "`** | `updateActions` `{ id: "2", text: "   " }` | Server normalizes `"do"` formatting to `"\n> \n"`. Slot `"2"` stays active (`undoneAt: null`, `actionCount` unchanged). |
| **Erase / Undo middle action** | `updateActions` `{ id: "2", text, undoneAt: "<ISO>" }` | Soft-deletes slot `"2"`: `actionCount` decrements by 1; `read.actions` **filters out** `"2"`; `actionWindow` **keeps** `"2"` with `undoneAt` set. IDs `"3"`, `"4"`, `"5"` **do not renumber**. |
| **Restore / Redo erased action** | `updateActions` `{ id: "1", text, undoneAt: null }` | Cleanly restores slot `"1"` in its original position: `actionCount` increments by 1 and `"1"` reappears in `read.actions` at slot `"1"`. |
| **Append turn after mid-stream erase** | `actionRequest` (`type: "say"`) after `"2"` was undone | Appends `"6"` (`type="say"`) and `"7"` (`type="continue"`). Existing IDs never shift; erased slot `"2"` stays `"2"`. |
| **Append pure story without AI (`cachedOutput`)** | `actionRequest` (`type: "story"`, `cachedOutput: ""` and non-empty `cachedOutput: "..."`) | **Ignored for normal `"story"` turns.** Both calls still invoked the LLM (~5–6 s) and generated a fresh AI `"continue"` action (`#N+1`), discarding `cachedOutput`. |
| **Append pure story without AI (`lengthOverride: 0`)** | Both `addAction` and `actionRequest` with `lengthOverride: 0` | **Ignored / clamped to minimum generation length.** Both calls still invoked the LLM (~5–6 s) and appended a full-length `"continue"` action (`#N+1`). |
| **Create new slot via `updateActions`** | `updateActions` `{ id: "19", text: "..." }` | Rejected with `{ code: 500, success: false, message: "Actions out of sync: expected 1 actions, found 0" }`. |

---

## 6. QuickJS Script Hook Mechanics (`stop: true` vs. Output Suppression)

Live probes testing `AID-Modules` + `AID-Getopt` (`/aid-modules --llm=off|on`) alongside attached downstream scripts (`Entity-Cards`) revealed two critical backend invariants in AI Dungeon's turn-commit pipeline:

| Script Hook Return Value | Backend `processingState` | Committed to `Action` History? | Why |
| :--- | :--- | :--- | :--- |
| `onInput` returns `{ text: "" }` (empty string) | `"failed"` (~790 ms) | **NO — Entire turn rolled back!** | Backend forbids 0-length `onInput` text (`"\u200B"` is the minimum non-empty placeholder). |
| `onInput` returns `{ text, stop: true }` | `"failed"` (~670 ms) | **NO — Entire turn rolled back!** | `stop: true` is an **input-abort / turn-rejection** signal, not "save input without AI". |
| `onModelContext` returns `{ text, stop: true }` | `"failed"` (~700–820 ms) | **NO — Entire turn vetoed/rolled back!** | By design, `stop: true` (valid on `onModelContext`) is AI Dungeon's **turn-veto** mechanism (e.g. rejecting an invalid RPG action with a `state.message` toast without adding the rejected input to the story), not "commit input without AI". |
| `onOutput` returns `{ text: "" }` (empty string) | `"failed"` (~6–8 s) | **NO — Entire turn rolled back!** | Backend rejects 0-length final output (`text === ""`) as a failed generation and rolls back the input action too. |
| `onModelContext` returns `{ text: "", stop: false }` (or `" "`) **AND** `onOutput` returns `"\u200B"` | `"idle"` (~3.9–5.9 s) | **YES — Saves input `#N` + invisible `"\u200B"` `#N+1`!** | `onModelContext` **does** accept `""` (or `" "`), sending zero story context to the LLM, while `"\u200B"` (Zero-Width Space — LewdLeah's `Inner-Self` convention) satisfies `onOutput` non-empty validation with zero visual height. |
| `onInput` keeps `text`, `onModelContext` returns `""`, **AND** `onOutput` echoes `input` `text` | `"idle"` (~4.1–6.7 s) | **YES — Duplicates the turn (`#N` + `#N+1`)!** | Because AI Dungeon pre-formats `do` (`"\n> You ...\n"`) and `say` (`"\n> You say, \"...\"\n"`) *before* `onInput` runs and saves `onInput`'s return into `#N`, echoing that text in `onOutput` writes a second copy right below it as `type="continue"`. Moving it (`onInput -> "\u200B"`, `onOutput -> text`) avoids duplication, but strips native `do`/`say` action styling (leaving an empty `do`/`say` slot `#N` and plain `continue` text in `#N+1`). |

### How `/aid-modules --llm=off|on` Must Work
Because `stop: true` is a turn-veto (discarding the player's input) and `onOutput: ""` fails empty-output validation, a persistent **"Story-Only / LLM-Off" switch** (`/aid-modules --llm=off` -> `state._aid_llm_disabled = true`) works by:
1. **`onInput`:** Leaves normal `story` / `do` / `say` text intact so it commits into slot `#N` (and uses `text ||= "\u200B"` if empty).
2. **`onModelContext`:** When `state._aid_llm_disabled` is active (and not a command turn), replaces `text` with a minimal 1–2 token stub (`"Say ok"` or `" "`) with `stop: false`—preventing full-context LLM churn while keeping the turn transaction valid. *(Also reduces slash-command latency/cost if applied on command turns!)*
3. **`onOutput`:** When `state._aid_llm_disabled` is active (and no slash-command output is queued), replaces the AI's reply with `"\u200B"` (Zero-Width Space, `U+200B`). Unlike `"\n"`, `"\u200B"` adds **zero visual whitespace** in the browser story stream and is already treated as an invisible no-op action by `Inner-Self` / `Inner-Entity` (`/^[\u200B-\u200D]*$/`) and `Entity-Cards`.

---

## 7. Design Implications for an Enhanced Story Editor & Schemanix VFS

### 7.1 What You *Cannot* Do
1. **No mid-stream slot insertion:** You cannot splice a new `Action` record between `"18"` and `"19"`.
2. **No slot-type mutation:** You cannot convert an existing `"do"` or `"say"` action into `"story"` (or vice versa) via `updateActions`.
3. **Zero-LLM single-slot append does not exist on AI Dungeon's backend:** Every committed turn **must** pass through LLM inference (`stop: false`) and **must** produce a non-empty `continue` slot (`"\n"` minimum), because both `stop: true` and `onOutput: ""` roll back the entire turn transaction.

### 7.2 What You *Can* Build Cleanly (and Why It Works Well)
1. **Rich Multi-Paragraph / Block Editing Inside Existing `Action` Slots (Best Path for Story Editor):**
   - Because AI Dungeon concatenates active `read.actions` text when building LLM context—and `Action.text` accepts arbitrary length and `\n\n` paragraph breaks—an enhanced browser Story Editor (or Schemanix VFS view) can let the user **split, rearrange, insert, and edit paragraphs freely**, saving the resulting text back into the existing `Action` slot(s) via `updateActions` in ~100 ms with **zero** LLM turns!
   - Even better: if an adventure already has silent `"\n"` `continue` slots (from slash commands or `--llm=off` turns), `updateActions` can repurpose those existing `continue` slots directly into real story paragraphs!
2. **`/aid-modules --llm=off|on` for Interactive Multi-Turn Authoring:**
   - Using the **Tiny Context (`"Say ok"`) + `"\n"` Output** pattern above, players in the browser can toggle `/aid-modules --llm=off`, enter multiple consecutive `Story`, `Do`, and `Say` turns without AI prose interrupting their scene, and toggle `/aid-modules --llm=on` when ready for the AI to respond.
   - Bonus optimization: applying the same `"Say ok"` minimal-context replacement whenever `state.GetoptSandbox.commandOutput` or `st._aid_modules_cmd_out` is queued cuts slash-command turn latency roughly in half (~8.4 s -> ~4.1 s) and avoids sending the entire story context to the LLM on `/help` or `/aid-modules` commands!
3. **True Non-Destructive Mid-Stream Erase & Restore ("Surgical Undo / History Manager"):**
   - Unlike AI Dungeon's native Undo button (which only pops from the tail of the story), `updateActions` allows setting `undoneAt` (or restoring `undoneAt: null`!) on **any arbitrary middle action `#k`** without touching actions `#k+1 .. #N`.
   - Failed or diagnostic slash-command turns (like `/EC mode -> ...` + `"\n"` continuations cluttering `actionWindow`) can be batch-swept out of active history in **one** `updateActions` call by setting `undoneAt` on those specific IDs—instantly cleaning up the story and reclaiming context tokens while keeping every action reversible.
4. **Schemanix VFS Projection (`actions/` or `story.md`) & Adventure Export/Import:**
   - `exportAdventure(shortId, format: json | markdown)` + `adventureExportStatus` natively exports full adventures; there is no `importAdventure` mutation (only `importStoryCards` with `MERGE | REPLACE` and server-side `duplicateAdventure`).
   - If `@schemanix/driver-aid` exposes adventure actions in a future version, active story views should read from `adventure.read(...)` (which filters `undoneAt == null`), while individual slots (`actions/0004-story`, etc.) map cleanly to `f:rw` files backed by `updateActions`.

