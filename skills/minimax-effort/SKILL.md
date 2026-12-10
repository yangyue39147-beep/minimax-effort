---
name: minimax-effort
description: Inspect and control the reasoning effort (推理等级 / thinking level) of MiniMax models in the local MiniMax Code runtime. Use when the user wants to switch MiniMax M4 or M3.1-Flash between low/medium/high/xhigh/max, asks why a MiniMax model shows no effort slider, reports that switching the effort level changes nothing, or wants to verify whether the upstream endpoint honours reasoning_effort.
---

# MiniMax reasoning-effort control

Goal: make the "推理等级" (reasoning level) slider in MiniMax Code actually change how hard
MiniMax M4 / M3.1-Flash think, and report honestly when it does not.

## Why the naive fix fails

Two independent problems must both be solved.

1. **Missing declaration.** A model only shows an effort slider when its config entry declares
   `reasoning: true` and `thinking.effortOptions`. A model without them has no slider at all.
2. **Wrong protocol.** MiniMax's Anthropic-compatible endpoint
   (`https://api.minimax.cn/anthropic`) ignores `reasoning_effort` and `output_config.effort`.
   The OpenAI-compatible endpoint (`https://api.minimax.cn/v1`) is the one that honours
   `reasoning_effort`. Declaring levels on the Anthropic endpoint produces a slider that
   changes nothing.

There is a third, runtime-level caveat: **MiniMax Code rewrites `defaultModel` and
`defaultModelThinking.effort` whenever a session is opened**, using that session's own model
and effort. Editing only those two fields is therefore not durable. The durable fix is to make
the provider itself capable, and let the user pick model and effort from the composer model menu.

## Procedure

1. **Diagnose first.** Call `minimax_effort_show`. It reports the default model, the default
   effort, and every MiniMax model with its API protocol, base URL and declared effort options.

2. **Repair the provider** when a MiniMax provider lacks effort declarations or still uses the
   Anthropic protocol. Call `minimax_effort_enable`. It:
   - switches the MiniMax custom provider to `api: openai-completions` and
     `baseURL: https://api.minimax.cn/v1`;
   - adds `reasoning: true` plus the five-level `thinking.effortOptions` to `MiniMax-M4` and
     `MiniMax-M3.1-Flash`;
   - writes a timestamped `config.yaml.bak-*` before changing anything.
   Pass `protocol: "keep"` when the user only wants the declarations repaired.
   Tell the user to restart MiniMax Code afterwards: the provider protocol is loaded at runtime
   start, so the running session keeps the old protocol snapshot.

3. **Verify the endpoint honours the parameter.** Call `minimax_effort_probe`. It issues a real
   request per effort level and reports HTTP status, output tokens and thinking length.
   - An invalid effort value returning HTTP 400 proves the server validates the parameter.
   - Compare low against max output tokens to see how much more the model thinks at the higher
     level.
   Report the measured numbers. Do not claim an effect from a single sample: reasoning length
   varies between runs, so repeat a few times before drawing conclusions.

4. **Switch the level.** For a one-off default change call `minimax_effort_set` with the effort
   and optionally a model. Remind the user that opening a session can rewrite these two fields,
   and that the reliable way to switch is the model menu in the composer, which offers the model
   and its "推理等级" together.

5. **Keep the advice consistent with MiniMax's own guidance:** pick the level before the first
   message, because prefix caching is bound to "model + effort" and switching mid-conversation
   makes the whole history recompute at full price.

## Reporting

State plainly:

- whether the model has a slider now, and why;
- whether the endpoint really honours the value, backed by the probe result;
- what the user must do next, usually: restart MiniMax Code, then pick model and level in the
  model menu.

Never present a declared level as proof that the level works. Declaration is necessary, not
sufficient; the probe is what proves it.
