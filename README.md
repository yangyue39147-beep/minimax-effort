# MiniMax Effort

Control the reasoning effort (推理等级 / thinking level) of MiniMax models in MiniMax Code, and
verify that the upstream endpoint really honours the value you pick.

## The problem

Two independent problems stop the MiniMax 推理等级 slider from working in MiniMax Code.

1. **Missing declaration.** MiniMax Code only renders an effort slider for a model whose config
   entry declares `reasoning: true` and `thinking.effortOptions`. MiniMax-M4 shipped without
   them, so the slider was simply absent.
2. **Wrong protocol.** MiniMax's Anthropic-compatible endpoint (`https://api.minimax.cn/anthropic`)
   ignores `reasoning_effort` and `output_config.effort`. The OpenAI-compatible endpoint
   (`https://api.minimax.cn/v1`) is the one that honours `reasoning_effort`. Declaring the levels
   on the Anthropic endpoint produces a slider that changes nothing.

This plugin fixes both, then proves the result by calling the endpoint.

A third, runtime-level caveat matters as well: **MiniMax Code rewrites `defaultModel` and
`defaultModelThinking.effort` whenever a session is opened**, using that session's own model and
effort. Editing only those two fields is not durable. The durable fix is to make the provider
capable and then pick model plus level from the composer model menu.

## Example prompt

```
Switch MiniMax M4 to the max reasoning level and verify the endpoint honours it.
```

## Expected result

The agent reports the current model and effort, repairs the MiniMax provider so the slider works,
probes the endpoint at two effort levels, and states the measured output-token difference. It then
asks you to restart MiniMax Code and to pick the model plus 推理等级 in the composer model menu.

## Tools

| Tool | Purpose |
| --- | --- |
| `minimax_effort_show` | Report the default model, default effort, and every MiniMax model with its protocol, base URL and declared effort options. |
| `minimax_effort_list_models` | List MiniMax API models and their effort declarations only. |
| `minimax_effort_set` | Set the default effort, and optionally the default model. |
| `minimax_effort_enable` | Switch the MiniMax custom provider to the OpenAI-compatible protocol and add the five-level declaration to MiniMax-M4 and MiniMax-M3.1-Flash. |
| `minimax_effort_probe` | Call the endpoint directly with a given effort and report HTTP status, output tokens and thinking length. |

Every write creates a timestamped `config.yaml.bak-*` next to the config before changing anything.

## Requirements

- MiniMax Code Desktop. The plugin edits the local runtime `config.yaml`.
- Node.js 22.18.0 or newer on `PATH`. The bundled MCP server is plain Node.js with no native
  dependencies.
- A MiniMax API key in `config.yaml` under `custom_provider.<id>.options.apiKey`. The key is read
  locally and used only as the request authorization header.

## Supported platforms

- Windows, macOS and Linux.
- The endpoint probe requires outbound HTTPS to `api.minimax.cn`.

## Network destinations and data handled

- `https://api.minimax.cn/v1/chat/completions` is contacted only when `minimax_effort_probe` runs.
  The request carries a fixed arithmetic prompt, the model id and the effort level. No conversation
  content and no API key value is sent in the request body.
- The key is read from the local `config.yaml` and used only as the `Authorization` header for that
  request. It is never logged, never printed in tool output, never written to disk by this
  plugin, and never sent to any other host.
- No other network request is made and the plugin has no telemetry.

## Scope of the configuration edits

All edits are confined to the `custom_provider` section of `config.yaml` and only to providers
whose `baseURL` points at `api.minimax.cn`. The built-in `provider.minimax` route that serves the
hosted MiniMax models is never modified, and model entries other than MiniMax-M4 and
MiniMax-M3.1-Flash are left untouched.

## Files

- `server.js` — the MCP server, stdio transport.
- `mcp.json` — MCP server declaration.
- `skills/minimax-effort/SKILL.md` — the procedure the agent follows.
- `plugin.json` — portable Agent Plugins 1.0 manifest.

## Troubleshooting

**`spawn node ENOENT` / "Failed to connect MCP server"**

MiniMax Code starts the MCP server through `node` on `PATH`. If Node.js is missing, the plugin
loads but its tools are unavailable and the runtime log shows `spawn node ENOENT`.

1. Install Node.js 22.18.0 or newer. On Windows: `winget install OpenJS.NodeJS.LTS`.
2. **Restart MiniMax Code.** The runtime inherits `PATH` only when it starts, so installing
   Node.js while the app is running is not enough; the running process keeps its old `PATH`.
3. Confirm with `node --version` in a fresh terminal, then restart the app once more if needed.

**The slider appears but nothing changes**

The model declares effort levels but the provider still points at
`https://api.minimax.cn/anthropic`, which ignores the parameter. Run `minimax_effort_enable` to
switch the provider to `https://api.minimax.cn/v1`, then restart MiniMax Code.

**The slider is missing entirely**

The model entry has no `reasoning: true` and `thinking.effortOptions`. Run
`minimax_effort_enable` to add the five-level declaration.

## Compatibility note

This repository ships the portable Agent Plugins 1.0 layout: a root `plugin.json` plus
`mcp.json` and `skills/`. Installing it gives you the Skill and the MCP server.

MiniMax-specific manifest fields, such as a plugin icon, the `Code` category and example
queries, are not part of this portable layout. They only apply through the MiniMax Code
plugin manifest, which lives in the locally installed copy of this plugin.

### The effort levels must be real levels

**Verified.** A model entry that lists a literal `default` inside `thinking.effortOptions`, or that
carries a `thinking.defaultEffort` field, makes the desktop model menu drop the effort slider for
that model — even though the same list looks valid in the file. The slider reappears once only real
levels are declared:

```yaml
thinking:
  effortOptions:
    - low
    - medium
    - high
    - xhigh
    - max
```

This was confirmed by comparing a model that showed the slider against ones that did not: the
working provider declared levels only, while the broken ones carried the extra `default` entry and
`defaultEffort`. After normalising both, the slider appeared.

`minimax_effort_enable` performs this normalisation automatically. Restart MiniMax Code afterwards
so the model menu rebuilds from the edited config.
## License


Apache-2.0. See `LICENSE`.
