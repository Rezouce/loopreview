---
marp: true
title: Why LoopReview
paginate: true
---

<!-- A Marp slide deck: each "---" starts a slide. Read it on GitHub as a page, or show it as
slides with Marp (the VS Code extension, or `npx @marp-team/marp-cli docs/why-loopreview.md`). -->

# Why LoopReview

AI agents now write most of our branches. Reviewing them the usual way kept failing, in the same few ways.

LoopReview (`lr`) is what we built to fix each one. This deck goes through them: what happens without lr, then the part of lr that answers it.

---

## The setting

- An agent writes a branch from a request: an issue, a ticket, a prompt.
- Someone has to decide whether it can merge.
- Asking another agent "review this" seemed enough. It was not.

Nine problems came back again and again. One slide each.

---

## 1. The reviewer does not know what was asked

**Without lr.** The reviewer sees the code and nothing else. It cannot tell what the request was, what must keep working, or why the author chose one way over another. So it judges style, and misses the change that does the wrong thing well.

**With lr.** The author writes a **manifest**, recorded by `lr analyze`: the intent, the acceptance criteria, what must not break, the decisions with why, and the evidence that proves it works. Every agent after it reads the manifest as a claim to check against the code.

---

## 2. "It works", with no proof

**Without lr.** The agent says it is done. Nobody ran anything. A green test suite says nothing about whether the user gets what was asked.

**With lr.** `lr verify` gets one agent to run the evidence of the manifest and check each item: ✓ or ✗, never a score. For each acceptance criterion it makes a **human proof**, something a reader sees without running anything: a screenshot, a video, a command's output. The page keeps what it saw.

---

## 3. One agent reviewing everything stays shallow

**Without lr.** One agent asked to check bugs, tests, security, design and docs at once skims all of them. It reads the diff and stops there.

**With lr.** `lr review` runs reviewers on **criteria**: nine by default, or your own, one Markdown file each. You give each criterion to the agent, model and reasoning level you pick: one agent per criterion goes deeper, one for all costs less. Each works in its own checkout: it runs the tests and tries edge cases, it does not only read.

---

## 4. Too many findings, and no idea which ones matter

**Without lr.** A review comes back with forty remarks. Some break the product, most are taste. They all look alike, so either everything blocks or nothing does.

**With lr.** A reviewer gives no score. It says what each finding does (its **harm**: breaks, misleads, slows, polish) and who meets it (its **reach**: normal users, the maintainer, a rare case). Each criterion's rule says which of these block. lr derives the score; the rest is minor, fixed now or left as is.

---

## 5. Remarks nobody can act on

**Without lr.** "Consider improving error handling." Long paragraphs, file names, line numbers, ids. The author cannot tell what is wrong or what to do about it.

**With lr.** A reviewer hands in with `lr submit`, which refuses a result that does not hold up: a score below 10 or a ✗ that does not say what is wrong, a sentence of more than 25 words, a file name, an id or a number. The code a remark is about goes in its locations, which lr reads with git and shows next to it.

---

## 6. Review loops that never end, or agree with themselves

**Without lr.** "Review again until it is clean." The reviewer raises the same wrong remark forever, or the author argues and the reviewer gives in. Nobody knows which remarks are still open.

**With lr.** Each **remark** has a number, a state and a history. The author answers it, fixed or disputed, with `lr respond`. Its reviewer judges the answer on the next pass. A dispute it refuses waits for a human to settle it (`lr settle`). And a tool loops only when the request gives a condition to stop on.

---

## 7. Results lost in a chat

**Without lr.** The review lives in a conversation that scrolls away. The next session starts from nothing, and the person who merges never sees it.

**With lr.** A branch has one living **evaluation** per target: the analysis, every pass, every remark and every answer, for as long as the branch lives. Each tool adds to it. It shows as a static HTML page, one file that opens in any browser, with no server. For the person who merges, `lr show --pr` writes the pull request's description: the request, each acceptance criterion with its result, the screenshots, the impact.

---

## 8. Branches too big to review

**Without lr.** An agent's branch does five things in two thousand lines. Nobody reads it well in one pull request, and cutting it by hand is tedious and error-prone.

**With lr.** `lr split` lists the branch's changes. The author groups them into chunks, each about one thing, and the user approves the plan. `lr split --plan` makes one branch per chunk, refuses a plan that leaves a change out, and checks that all of them together give back the branch, to the byte. The author runs the project's checks on each branch, so that each merges on its own, or after the chunk it builds on.

---

## 9. Not knowing where to look hard

**Without lr.** A one-line change to payments and a new help page get the same attention. The person who merges cannot tell which one needs it.

**With lr.** `lr impact` gets an agent to rate the change on three axes, each low, medium or high: **blast radius** (how far a fault can reach), **behavioral complexity** (how hard it is to get right) and **potential damage** (how bad a fault is where it lands). Each rating says why, with the code it rests on. After a split, it rates each pull request.

---

## The problems and their answers

| Problem                                | The part of lr that answers it                         |
| -------------------------------------- | ------------------------------------------------------ |
| The reviewer does not know what was asked | The manifest, `lr analyze`                          |
| "It works", with no proof              | `lr verify` and its human proofs                       |
| One agent stays shallow                | Criteria, each on its own agent, `lr review`           |
| Too many findings                      | Harm, reach and each criterion's block rule            |

---

## The problems and their answers, continued

| Problem                                | The part of lr that answers it                         |
| -------------------------------------- | ------------------------------------------------------ |
| Remarks nobody can act on              | `lr submit` and its checks                             |
| Loops that never end                   | Remarks with a state, `lr respond`, `lr settle`        |
| Results lost in a chat                 | One living evaluation, its HTML page, `lr show --pr`   |
| Branches too big to review             | `lr split`                                             |
| Not knowing where to look hard         | `lr impact`                                            |

---

## How you use it

You do not type these commands. You ask the agent that wrote the branch, in plain words, with the `loopreview` skill installed:

- "review my branch": analyze, then one pass of verify and of the reviewers you pick;
- "align my branch": analyze and impact, then verify until no verify remark is open;
- "review the tests until no fix is left";
- "split it for the pull requests".

Each call runs one pass and stops: how many, and when to stop, is your request's call.

---

## Next

- The [README](../README.md): what each tool does, the criteria, the page, installation.
- The [glossary](../GLOSSARY.md): the words lr uses, and the ones it avoids.

```sh
npm install -g loopreview
lr install-skills
```
