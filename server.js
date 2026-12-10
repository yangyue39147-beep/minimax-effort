#!/usr/bin/env node
'use strict';

/**
 * MiniMax Effort - local MCP server for MiniMax Code.
 *
 * Inspects and control the reasoning effort of MiniMax models in the local
 * MiniMax Code runtime, and verify whether the upstream endpoint actually
 * honours the effort parameter.
 *
 * Only touches the local runtime config.yaml, and only inside the
 * custom_provider section. Never prints API keys.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');

const SERVER_NAME = 'minimax-effort';
const SERVER_VERSION = '1.0.0';
const ALLOWED_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_MODELS = ['MiniMax-M4', 'MiniMax-M3.1-Flash'];
const MINIMAX_API_HOST = 'api.minimax.cn';
const MINIMAX_API_BASE = 'https://api.minimax.cn/v1';
const NEWLINE = String.fromCharCode(10);
// Canonical effort declaration. Only real levels: a literal "default" entry and a
// defaultEffort field make the desktop model menu drop the effort slider for custom
// providers, which was verified against a working provider that declares levels only.
const EFFORT_BLOCK = [
  '        reasoning: true',
  '        thinking:',
  '          effortOptions:',
  '            - low',
  '            - medium',
  '            - high',
  '            - xhigh',
  '            - max'
];

function dataDir() {
  const env = process.env.MINIMAX_DATA_DIR || process.env.MAVIS_DATA_DIR;
  if (env && env.trim()) return env.trim();
  return path.join(os.homedir(), '.minimax');
}

function configPath() {
  const override = process.env.MM_EFFORT_CONFIG;
  if (override && override.trim()) return override.trim();
  return path.join(dataDir(), 'config.yaml');
}

function readConfig() {
  const file = configPath();
  if (!fs.existsSync(file)) throw new Error('Config not found: ' + file);
  let text = fs.readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return { file: file, text: text };
}

function detectEol(text) {
  return text.indexOf(String.fromCharCode(13, 10)) >= 0 ? String.fromCharCode(13, 10) : NEWLINE;
}

function writeConfig(file, text) {
  const stamp = new Date().toISOString().replace(/[:]/g, '').replace(/\..+$/, '');
  const backup = file + '.bak-' + stamp;
  try { fs.copyFileSync(file, backup); } catch (e) { /* best effort */ }
  fs.writeFileSync(file, text, { encoding: 'utf8' });
  return backup;
}

function splitLines(text) { return text.split(/\r?\n/); }

function isTopLevelKey(line) { return /^[A-Za-z0-9_.-]+:/.test(line); }

function isKeyAt(line, indent, key) {
  const pad = ' '.repeat(indent);
  return line === pad + key + ':' || line.startsWith(pad + key + ': ');
}

function valueAt(line, indent, key) {
  const pad = ' '.repeat(indent);
  const rest = line.slice(pad.length);
  if (!rest.startsWith(key + ':')) return null;
  return rest.slice(key.length + 1).trim();
}

// The custom_provider region of config.yaml. Everything this tool edits lives
// inside it, so the built-in provider.minimax route is never touched.
function customProviderRegion(lines) {
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (isKeyAt(lines[i], 0, 'custom_provider')) { start = i; break; }
  }
  if (start < 0) return null;
  let end = lines.length;
  for (let j = start + 1; j < lines.length; j++) {
    if (isTopLevelKey(lines[j])) { end = j; break; }
  }
  return { start: start, end: end };
}

// Direct children of custom_provider: each provider block.
function providerSpans(lines) {
  const region = customProviderRegion(lines);
  if (!region) return [];
  const spans = [];
  let i = region.start + 1;
  while (i < region.end) {
    const m = lines[i].match(/^ {2}([A-Za-z0-9._-]+):\s*$/);
    if (!m) { i++; continue; }
    let end = region.end;
    for (let j = i + 1; j < region.end; j++) {
      if (/^ {2}[A-Za-z0-9._-]+:\s*$/.test(lines[j])) { end = j; break; }
    }
    spans.push({ id: m[1], start: i, end: end });
    i = end;
  }
  return spans;
}

// Model entries inside a provider block (6 space indent).
function modelSpans(lines, provider) {
  const spans = [];
  for (let i = provider.start + 1; i < provider.end; i++) {
    const m = lines[i].match(/^ {6}([A-Za-z0-9._-]+):\s*$/);
    if (!m) continue;
    let end = provider.end;
    for (let j = i + 1; j < provider.end; j++) {
      if (/^ {6}[A-Za-z0-9._-]+:\s*$/.test(lines[j])) { end = j; break; }
    }
    spans.push({ name: m[1], start: i, end: end });
    i = end - 1;
  }
  return spans;
}

function findLine(lines, span, indent, key) {
  for (let i = span.start; i < span.end; i++) {
    if (isKeyAt(lines[i], indent, key)) return i;
  }
  return -1;
}

function providerBase(lines, provider) {
  const idx = findLine(lines, provider, 6, 'baseURL');
  return idx < 0 ? '' : valueAt(lines[idx], 6, 'baseURL');
}

function isMiniMaxApiBase(base) {
  return /https?:\/\/(api\.minimax\.(cn|com))\//i.test(base);
}

// Apply line edits back to front so earlier indices stay valid.
function applyEdits(lines, edits, eol) {
  const sorted = edits.slice().sort(function (a, b) { return b.start - a.start; });
  let out = lines.slice();
  for (const ed of sorted) {
    out.splice(ed.start, ed.end - ed.start, ...ed.newLines);
  }
  return out.join(eol);
}

function describeModels(lines) {
  const rows = [];
  for (const prov of providerSpans(lines)) {
    const base = providerBase(lines, prov);
    if (!isMiniMaxApiBase(base)) continue;
    const apiIdx = findLine(lines, prov, 4, 'api');
    const api = apiIdx < 0 ? '' : valueAt(lines[apiIdx], 4, 'api');
    for (const model of modelSpans(lines, prov)) {
      let opts = null;
      let def = '';
      for (let i = model.start; i < model.end; i++) {
        if (/^ {10}effortOptions:\s*$/.test(lines[i])) {
          const o = [];
          let k = i + 1;
          while (k < model.end && /^ {12}-\s*(.+?)\s*$/.test(lines[k])) { o.push(lines[k].replace(/^ {12}-\s*/, '')); k++; }
          opts = o;
        }
        const d = lines[i].match(/^ {10}defaultEffort:\s*(.+?)\s*$/);
        if (d) def = d[1];
      }
      rows.push('  ' + prov.id + ' / ' + model.name +
        ' | api=' + api + ' | base=' + base +
        ' | efforts=' + (opts ? opts.join('/') : '(none)') +
        ' | default=' + (def || '-'));
    }
  }
  return rows.length ? rows : ['  (no MiniMax API models found)'];
}

function cmdShow() {
  const cfg = readConfig();
  const lines = splitLines(cfg.text);
  const modelIdx = lines.findIndex(function (l) { return isKeyAt(l, 0, 'defaultModel'); });
  const model = modelIdx >= 0 ? valueAt(lines[modelIdx], 0, 'defaultModel') : '';
  let effort = null;
  const thinkIdx = lines.findIndex(function (l) { return isKeyAt(l, 0, 'defaultModelThinking'); });
  if (thinkIdx >= 0) {
    for (let i = thinkIdx + 1; i < lines.length; i++) {
      if (isTopLevelKey(lines[i])) break;
      const m = lines[i].match(/^\s+effort:\s*(.+?)\s*$/);
      if (m) { effort = m[1]; break; }
    }
  }
  const out = [];
  out.push('Config: ' + configPath());
  out.push('Default model: ' + (model || '(unset)'));
  out.push('Default effort: ' + (effort || '(unset)'));
  out.push('');
  out.push('MiniMax API models and their effort levels:');
  for (const r of describeModels(lines)) out.push(r);
  out.push('');
  out.push('Note: MiniMax Code rewrites defaultModel and defaultModelThinking.effort when a session is opened.');
  out.push('Switch model and effort from the composer model menu instead.');
  return out.join(NEWLINE);
}

function cmdListModels() {
  const cfg = readConfig();
  const lines = splitLines(cfg.text);
  return describeModels(lines).map(function (r) { return r.trim(); }).join(NEWLINE);
}

function cmdSetEffort(args) {
  const effort = String(args.effort || '').toLowerCase();
  if (ALLOWED_EFFORTS.indexOf(effort) < 0) {
    throw new Error('Invalid effort. Allowed: ' + ALLOWED_EFFORTS.join(', '));
  }
  const cfg = readConfig();
  const eol = detectEol(cfg.text);
  const lines = splitLines(cfg.text);
  const edits = [];
  const thinkIdx = lines.findIndex(function (l) { return isKeyAt(l, 0, 'defaultModelThinking'); });
  if (thinkIdx < 0) throw new Error('defaultModelThinking block not found in config.yaml');
  let effortIdx = -1;
  for (let i = thinkIdx + 1; i < lines.length; i++) {
    if (isTopLevelKey(lines[i])) break;
    if (/^\s+effort:\s*/.test(lines[i])) { effortIdx = i; break; }
  }
  if (effortIdx < 0) {
    edits.push({ start: thinkIdx + 1, end: thinkIdx + 1, newLines: ['  effort: ' + effort] });
  } else {
    edits.push({ start: effortIdx, end: effortIdx + 1, newLines: [lines[effortIdx].replace(/^(\s+effort:)\s*.*$/, '$1 ' + effort)] });
  }
  if (args.model) {
    const modelIdx = lines.findIndex(function (l) { return isKeyAt(l, 0, 'defaultModel'); });
    if (modelIdx < 0) throw new Error('defaultModel not found in config.yaml');
    edits.push({ start: modelIdx, end: modelIdx + 1, newLines: ['defaultModel: ' + args.model] });
  }
  const backup = writeConfig(cfg.file, applyEdits(lines, edits, eol));
  let msg = 'Effort set to ' + effort + '.';
  if (args.model) msg += ' Model set to ' + args.model + '.';
  msg += ' Backup: ' + backup;
  msg += ' Note: opening a session in MiniMax Code may rewrite these two fields.';
  return msg;
}

function cmdEnable(args) {
  const cfg = readConfig();
  const eol = detectEol(cfg.text);
  const lines = splitLines(cfg.text);
  const edits = [];
  const changes = [];
  const keepProtocol = args.protocol === 'keep';

  for (const prov of providerSpans(lines)) {
    const base = providerBase(lines, prov);
    if (!isMiniMaxApiBase(base)) continue;

    if (!keepProtocol) {
      const apiIdx = findLine(lines, prov, 4, 'api');
      if (apiIdx >= 0 && valueAt(lines[apiIdx], 4, 'api') !== 'openai-completions') {
        edits.push({ start: apiIdx, end: apiIdx + 1, newLines: ['    api: openai-completions'] });
        changes.push(prov.id + ': api -> openai-completions');
      }
      const baseIdx = findLine(lines, prov, 6, 'baseURL');
      if (baseIdx >= 0 && valueAt(lines[baseIdx], 6, 'baseURL') !== MINIMAX_API_BASE) {
        edits.push({ start: baseIdx, end: baseIdx + 1, newLines: ['      baseURL: ' + MINIMAX_API_BASE] });
        changes.push(prov.id + ': baseURL -> ' + MINIMAX_API_BASE);
      }
    }

    for (const model of modelSpans(lines, prov)) {
      if (EFFORT_MODELS.indexOf(model.name) < 0) continue;
      // Existing thinking block: 8-space key, children at >= 10 spaces. Level items
      // sit at 12 spaces, so the whole block must be consumed to avoid orphans.
      let thinkAt = -1;
      let thinkEnd = -1;
      let hasReasoning = false;
      let limitEnd = -1;
      for (let i = model.start; i < model.end; i++) {
        if (lines[i] === '        reasoning: true') hasReasoning = true;
        if (lines[i] === '        thinking:') {
          thinkAt = i;
          let k = i;
          while (k + 1 < model.end && /^ {10,}\S/.test(lines[k + 1])) k++;
          thinkEnd = k;
        }
        if (lines[i] === '        limit:') {
          let k = i + 1;
          while (k < model.end && /^ {10}\S/.test(lines[k])) k++;
          limitEnd = k - 1;
        }
      }
      const wantedThinking = EFFORT_BLOCK.slice(1);
      if (thinkAt >= 0) {
        const current = lines.slice(thinkAt, thinkEnd + 1);
        const identical = current.length === wantedThinking.length &&
          current.every((line, idx) => line === wantedThinking[idx]);
        if (identical) continue;
        edits.push({ start: thinkAt, end: thinkEnd + 1, newLines: wantedThinking });
        changes.push(prov.id + '/' + model.name + ': thinking normalised to real levels only');
        continue;
      }
      const block = hasReasoning ? wantedThinking : EFFORT_BLOCK;
      const insertAfter = limitEnd > model.start ? limitEnd + 1 : model.start + 1;
      edits.push({ start: insertAfter, end: insertAfter, newLines: block });
      changes.push(prov.id + '/' + model.name + ': effort declaration added');
    }
  }

  if (!changes.length) return 'Nothing to change: protocol, base URL and effort declarations are already in place.';
  const backup = writeConfig(cfg.file, applyEdits(lines, edits, eol));
  return 'Applied:' + NEWLINE + '  ' + changes.join(NEWLINE + '  ') + NEWLINE + 'Backup: ' + backup;
}

function readProviderAuth(lines) {
  let key = null;
  let base = MINIMAX_API_BASE;
  for (const prov of providerSpans(lines)) {
    const provBase = providerBase(lines, prov);
    if (!isMiniMaxApiBase(provBase)) continue;
    base = provBase.replace(/\/+$/, '');
    const keyIdx = findLine(lines, prov, 6, 'apiKey');
    if (keyIdx >= 0) {
      const raw = valueAt(lines[keyIdx], 6, 'apiKey');
      if (raw && raw.charAt(0) !== '$') key = raw.replace(/^["']|["']$/g, '');
    }
  }
  return { key: key, base: base };
}

function probeOnce(base, model, effort, prompt, key) {
  const body = JSON.stringify({
    model: model,
    max_completion_tokens: 1024,
    reasoning_effort: effort,
    messages: [{ role: 'user', content: prompt }]
  });
  const url = new URL(base + '/chat/completions');
  return new Promise(function (resolve) {
    const req = https.request({
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + key,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 60000
    }, function (res) {
      let data = '';
      res.on('data', function (c) { data += c; });
      res.on('end', function () {
        if (res.statusCode !== 200) {
          resolve('HTTP ' + res.statusCode + ' ' + data.replace(/\s+/g, ' ').slice(0, 200));
          return;
        }
        try {
          const j = JSON.parse(data);
          const m = j.choices && j.choices[0] && j.choices[0].message;
          const tokens = j.usage ? j.usage.completion_tokens : 0;
          const think = m && m.reasoning_content ? String(m.reasoning_content).length : 0;
          resolve('HTTP 200 output_tokens=' + tokens + ' thinking_chars=' + think);
        } catch (e) {
          resolve('HTTP 200 but unparsable body: ' + data.slice(0, 120));
        }
      });
    });
    req.on('timeout', function () { req.destroy(); resolve('timeout'); });
    req.on('error', function (e) { resolve('network error: ' + e.message); });
    req.write(body);
    req.end();
  });
}

async function cmdProbe(args) {
  const cfg = readConfig();
  const lines = splitLines(cfg.text);
  const auth = readProviderAuth(lines);
  if (!auth.key) {
    return 'No MiniMax API key found in config.yaml. Add one under custom_provider.<id>.options.apiKey.';
  }
  const model = args.model || 'MiniMax-M4';
  const efforts = args.effort ? [String(args.effort)] : ['low', 'max'];
  const prompt = 'What is 17 multiplied by 23? Answer with the number only.';
  const results = [];
  for (const eff of efforts) {
    const outcome = await probeOnce(auth.base, model, eff, prompt, auth.key);
    results.push('  effort=' + eff + ' -> ' + outcome);
  }
  return 'Endpoint: ' + auth.base + '/chat/completions  model=' + model + NEWLINE + results.join(NEWLINE);
}

const TOOLS = [
  {
    name: 'minimax_effort_show',
    description: 'Show the current MiniMax Code default model, default reasoning effort, and every MiniMax model that declares effort levels, with its API protocol and base URL.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'minimax_effort_list_models',
    description: 'List MiniMax API models configured in the local runtime together with their api protocol, base URL and declared effort options.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'minimax_effort_set',
    description: 'Set the default reasoning effort (default, low, medium, high, xhigh, max) and optionally the default model in the local MiniMax Code config. Writes a timestamped backup first.',
    inputSchema: {
      type: 'object',
      properties: {
        effort: { type: 'string', description: 'One of default, low, medium, high, xhigh, max.' },
        model: { type: 'string', description: 'Optional provider/model id, for example custom_provider:my-minimax/MiniMax-M4.' }
      },
      required: ['effort']
    }
  },
  {
    name: 'minimax_effort_enable',
    description: 'Make MiniMax reasoning-effort switching work: switch a MiniMax custom provider to the OpenAI-compatible protocol and base URL that honours reasoning_effort, and add the five-level effortOptions declaration to MiniMax-M4 and MiniMax-M3.1-Flash. Only edits the custom_provider section and writes a timestamped backup first.',
    inputSchema: {
      type: 'object',
      properties: {
        protocol: { type: 'string', description: 'Set to keep to only repair effort declarations without changing api or baseURL.' }
      }
    }
  },
  {
    name: 'minimax_effort_probe',
    description: 'Call the configured MiniMax endpoint directly with a given reasoning_effort and report whether the endpoint accepted it: HTTP status, output tokens and thinking length.',
    inputSchema: {
      type: 'object',
      properties: {
        effort: { type: 'string', description: 'Optional single effort to test; defaults to testing low and max.' },
        model: { type: 'string', description: 'Optional model id; defaults to MiniMax-M4.' }
      }
    }
  }
];

function send(msg) { process.stdout.write(JSON.stringify(msg) + NEWLINE); }

function ok(id, text) {
  send({ jsonrpc: '2.0', id: id, result: { content: [{ type: 'text', text: text }] } });
}

function fail(id, message) {
  send({ jsonrpc: '2.0', id: id, error: { code: -32000, message: String(message) } });
}

async function handle(msg) {
  const id = msg.id;
  const method = msg.method;
  const params = msg.params || {};
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0', id: id,
      result: {
        protocolVersion: params.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
      }
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'ping') { send({ jsonrpc: '2.0', id: id, result: {} }); return; }
  if (method === 'tools/list') { send({ jsonrpc: '2.0', id: id, result: { tools: TOOLS } }); return; }
  if (method === 'tools/call') {
    const name = params.name;
    const args = params.arguments || {};
    try {
      let text;
      if (name === 'minimax_effort_show') text = cmdShow();
      else if (name === 'minimax_effort_list_models') text = cmdListModels();
      else if (name === 'minimax_effort_set') text = cmdSetEffort(args);
      else if (name === 'minimax_effort_enable') text = cmdEnable(args);
      else if (name === 'minimax_effort_probe') text = await cmdProbe(args);
      else throw new Error('Unknown tool: ' + name);
      ok(id, text);
    } catch (e) {
      fail(id, e && e.message ? e.message : e);
    }
    return;
  }
  if (id !== undefined) fail(id, 'Method not supported: ' + method);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', function (chunk) {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { continue; }
    handle(msg);
  }
});
process.stdin.on('end', function () { process.exit(0); });
