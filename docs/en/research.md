# Research design

[← Docs](README.md) · [中文](../research.md)

Yan is both an everyday personal agent and a personal research project on **long-running collaboration** and **recursive self-improvement (RSI)**. This page sets out the questions it treats as research questions, the mechanisms it uses, and which parts are design trade-offs rather than settled claims. Usage and implementation details live in the other docs, linked from here.

## The problem

Single steps are getting stronger; the hard part is work that spans days and chats: context compaction, picking up in another conversation, waiting on an outside event, being woken by a report or a timer. At every resumption the model sees only the context of the moment — it forgets the original constraints, treats an unverified conclusion as settled, or changes some external state and never comes back to check.

Yan doesn't try to remove these failures by asking for a stronger model. It assumes the model is probabilistic and gives it a deterministic external frame:

- conclusions to establish and limits to keep live in the folder, not in the length of a conversation;
- when evidence changes, the item turns back to needs recheck; the model doesn't have to remember to look;
- a breach is stopped or sent to you before the action happens;
- uncertain judgements go to a reviewer who doesn't know the conversation;
- while waiting, no model is awake; events wake it;
- every step leaves a trace, and one reply can be rolled back.

Recursive self-improvement lands plainly here: Yan takes part in its own development, review and fixes, and contributes to real open-source projects (see **Open-source contributions** in the README) — using an agent that can rewrite its own code to test whether the frame holds, instead of assuming it already does.

## Core mechanisms

| Problem | Mechanism | Details |
| --- | --- | --- |
| Long jobs drift, original constraints fade | **Intent** (`.yan/图.json`): a DAG where each item is a conclusion to establish (`claim`), its check (`check`), premises (`needs`) and evidence; the root records your words from the original question | [Chat and Agent · Intent](work.md#intent) |
| Conclusions go stale, evidence changes | **Evidence regression**: files, folders (`dir:`), probes (`cmd:`) and tests (`test:`) keep fingerprints; a change turns the item to needs recheck and propagates upward; one check against the original question before finishing | [Chat and Agent · Intent](work.md#intent) |
| A standing condition gets broken | **Keeps** (`keep`): limits on actions carry `on`, running `test:`, blocking, or asking via `ask`; limits on results attach `test:` and rerun before finishing | [Chat and Agent · Intent](work.md#intent) |
| A step the rules aren't sure about | **Roles · Review**: a separately configured model sees only your words, the goals and keeps in the Intent, and the step about to happen; two-step verdict (pass / doubt + reason); a rejection goes back to the main model to try another way | [Permissions and sandbox](sandbox.md) |
| Waiting and parallel work | **Waits** (background commands, timers, event-driven wake-ups) and **subagents** (running in the background, messages and follow-up tasks); no model is awake while waiting | [Chat and Agent](work.md) |
| Context overload, switching chats | **Two memory layers**: cross-chat memory as texts by category, carried in the system prompt; folder memory (`.yan/记忆.md`) stays with the folder and is read fresh for every question | [Memory](memory.md) |
| Changes need to be undone | **Steps** and **checkpoints**: every step visible; a snapshot of the folder is taken before a reply first changes anything, and can be restored | [Chat and Agent · Checkpoints](work.md#checkpoints) |

These mechanisms combine freely; they aren't a fixed pipeline. The program supplies only the formal constraints and visibility ("an item doesn't hold while a premise doesn't", "changed evidence means needs recheck", "hold once before finishing"), and the model judges whether something holds. Better to keep the costs visible than to hard-code the flow.

## Design choices and limits

- **Prompts are in Chinese, in a mixed classical-vernacular style.** That is a choice for token economy and for models strong in Chinese; it is not language-neutral. In cross-language or cross-model comparisons it is a variable like the model itself and the interface language — don't conflate the gain from the architecture with the bias from Chinese prompts.
- **Permission levels, no defensive gate-keeping.** Ask first / Auto-review / Full auto are yours to choose; extra confirmations, switches and limits added "just in case" are kept out, with the sandbox, review and keeps as the backstop ([Permissions and sandbox](sandbox.md)).
- **The sandbox is static screening, not process isolation**; it guards against slips, not against an adversary ([Permissions and sandbox](sandbox.md)).
- **The model judges; the program doesn't hard-code the flow**: no automatic verification subagent, no repeated holds; the pre-finish check holds once and only prompts.
- **Not done here**: cloud hosting and account sync, mobile or touch adaptation, built-in multi-model cross-validation.

## How it is checked

- Repeatable checks in the repo: `npm run unit`, `npm run test` (end to end; needs Edge or Chrome), `node test/prompt-size.mjs` (the size of the system prompt and tool descriptions, measurable).
- Real-world checks: everyday long jobs, and Yan taking part in its own development and open-source contributions (see **Open-source contributions** in the README) — the merged PRs, reviews and CI records can all be checked.
- What to measure in a research comparison: how often a person has to intervene, breaches of constraints and rework counts, whether the end result meets the goal and its quality, and whether short tasks are slowed down. Evaluations must pin the model and prompt versions, and state prompt language as a variable.

## Known limits and open questions

- Model degeneration and upstream instability aren't the problem here — no mechanism is added just for one model's failures.
- If the state went stale because the user didn't say in time, the answer is telling in time; the system doesn't guess for them.
- The cost of Intent and keeps on short tasks: creating an Intent has a threshold (only for work that won't finish in one reply), and plain chats don't need one; but at what task length the benefit outweighs the cost, there is no public comparative data yet.
- The review model is an uninformed judge, not a guarantee: when review is unavailable, a flagged step already sent to it doesn't run (a step flagged only for leaving the folder falls back to the original rules).
