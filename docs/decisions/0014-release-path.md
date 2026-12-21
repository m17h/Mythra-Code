# 0014 · The release path: build everything now, Morgan tests once, the Mac comes last

- **Status:** accepted
- **Date:** 2026-12-21
- **Decided by:** Morgan
- **Changes:** PLAN.md M2.14, M3.8, M7.2, M7.4, M7.5 and M7.8 reworded; the order of M7

## Context

The coordinator listed what 2.0 still lacks before it can replace 1.x and suggested moving the evidence
layer and Plans to 2.1. Morgan: "macOS release needs to happen last once we're ready to ship. All of your
other things you said we still need to implement need to get done now. Get opus 5.6 agents to build it
all out now. I only want to test the app when we think it's ready for release. Then I will test it and
decide if it gets the green light for release or not."

## Decisions

1. **Everything else is built now**, on the PC: the evidence layer (M4), Plans (M5), the remaining PC
   hardening (M1.9 on the PC, M2.3), release tooling, the staging kit and update drill on the PC,
   performance, and the docs and release notes. Nothing moves to 2.1.
2. **Morgan tests once, at the release candidate.** The dogfood week (M2.14) and the two-week beta (M7.8)
   become one test by Morgan of a build the coordinator judges ready for release. Morgan gives the green
   light, or the findings become plan items and the cycle repeats.
3. **The Mac comes last.** After the green light on the PC: the Mac spike (M0.9), kill-and-reopen on the
   Mac (M1.9), the Mac pass (M3.8), signing and notarizing (M7.4), and the Mac halves of the release
   tooling and drill. Then publishing (M7.9, M7.10), which still waits on Morgan's word.
