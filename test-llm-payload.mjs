/**
 * Dry-run LLM payload inspector.
 *
 * Paste or provide HTML, simulate a read_page result, and print the provider
 * request body that would be sent to the configured LLM. This does not call an
 * LLM and does not require Chrome.
 *
 * Examples:
 *   node test-llm-payload.mjs --html fixture.html --task "Apply to this job" --out payload.json
 *   Get-Content fixture.html | node test-llm-payload.mjs --stdin --provider gemini
 */

import fs from 'node:fs/promises';
import process from 'node:process';

const DEFAULT_TASK = 'Analyze this page and decide the next browser automation action.';
const PROVIDER_CONFIGS = {
  anthropic: {
    provider: 'anthropic',
    apiBaseUrl: 'https://api.anthropic.com/v1/messages',
    model: 'claude-haiku-4-5-20251001',
    maxTokens: 8192,
    authMethod: 'apiKey',
    apiKey: 'test-key',
  },
  gemini: {
    provider: 'gemini',
    apiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-3-flash-preview',
    maxTokens: 8192,
    authMethod: 'apiKey',
    apiKey: 'test-key',
  },
  deepseek: {
    provider: 'deepseek',
    apiBaseUrl: 'https://api.deepseek.com/chat/completions',
    model: 'deepseek-chat',
    maxTokens: 8192,
    authMethod: 'apiKey',
    apiKey: 'test-key',
  },
  bedrock: {
    provider: 'bedrock',
    apiBaseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
    model: 'anthropic.claude-3-5-haiku-20241022-v1:0',
    maxTokens: 8192,
    authMethod: 'apiKey',
    apiKey: 'test-key',
  },
};

function parseArgs(argv) {
  const args = {
    provider: 'anthropic',
    task: DEFAULT_TASK,
    url: 'https://example.test/pasted-html',
    mode: 'summary',
    stage: 'after-read',
    stream: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--stdin') args.stdin = true;
    else if (arg === '--html') args.htmlPath = argv[++i];
    else if (arg === '--out') args.outPath = argv[++i];
    else if (arg === '--task') args.task = argv[++i];
    else if (arg === '--url') args.url = argv[++i];
    else if (arg === '--provider') args.provider = argv[++i];
    else if (arg === '--model') args.model = argv[++i];
    else if (arg === '--mode') args.mode = argv[++i];
    else if (arg === '--stage') args.stage = argv[++i];
    else if (arg === '--stream') args.stream = true;
    else if (arg === '--no-tools') args.noTools = true;
    else if (arg === '--only-tools') args.onlyTools = splitCsv(argv[++i]);
    else if (arg === '--exclude-tools') args.excludeTools = splitCsv(argv[++i]);
    else if (arg === '--show-tools') args.showTools = true;
    else if (arg === '--show-tool-outputs') args.showToolOutputs = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  return args;
}

function splitCsv(value) {
  return String(value || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

function usage() {
  return `Usage:
  node test-llm-payload.mjs --html fixture.html [--task "..."] [--provider anthropic|gemini|deepseek|bedrock] [--out payload.json]
  Get-Content fixture.html | node test-llm-payload.mjs --stdin

Options:
  --stage initial|after-read   initial = only user task; after-read = includes simulated read_page result
  --mode summary|actions|full  Shape of the simulated read_page result
  --no-tools                  Build payload without tool schemas
  --only-tools a,b,c          Send only these tool schemas in the payload
  --exclude-tools a,b,c       Remove these tool schemas from the payload
  --show-tools                Print tool names/descriptions instead of full payload
  --show-tool-outputs         Print representative tool result shapes
  --stream                    Set stream=true in providers that support it`;
}

const TOOL_OUTPUT_EXAMPLES = {
  read_page: {
    success: {
      output: 'PAGE: Example\nURL: https://example.test\n\nFIELDS:\n  [1] text "Email" required empty\n\nBUTTONS/LINKS:\n  [2] button "Continue"\n\nmode=summary',
    },
    screenshotSuccess: {
      output: 'PAGE: Example\n...',
      base64Image: '<jpeg base64 omitted>',
      imageFormat: 'jpeg',
    },
    error: { error: 'Failed to read page: debugger attach failed' },
  },
  find: {
    success: { output: '[ref_1] button "Continue" - visible\n[ref_2] input "Email" - visible' },
    error: { error: 'No matching elements found' },
  },
  form_input: {
    success: { output: 'Set email to "person@example.com" (was: "")' },
    selectSuccess: { output: 'Selected "United States" from dropdown (exact match)' },
    error: { error: 'Option "Foo" not found. Available: "United States", "Canada"' },
  },
  computer: {
    clickSuccess: { output: 'Clicked element 42 (JS fallback)' },
    screenshotSuccess: {
      output: 'Screenshot captured (id: screenshot_1)',
      base64Image: '<png/jpeg base64 omitted>',
      imageFormat: 'jpeg',
      imageId: 'screenshot_1',
    },
    error: { error: 'Click blocked: final submit requires confirm_submit:true and form_summary verification.' },
  },
  navigate: {
    success: { output: 'Navigated to https://example.test/jobs' },
    error: { error: 'Cross-domain navigation blocked. Pass confirm_cross_domain:true after seeing the URL in context.' },
  },
  get_page_text: {
    success: { output: 'Plain visible page text, capped by max_chars...' },
    error: { error: 'Page text exceeds max_chars. Use read_page or raise max_chars.' },
  },
  update_plan: {
    success: { output: 'Plan submitted for user approval.' },
  },
  tabs_create: {
    success: { output: 'Created new tab 123' },
  },
  tabs_context: {
    success: { output: 'Current tab group:\n* [101] Example - https://example.test\n  [123] New Tab - chrome://newtab/' },
  },
  tabs_close: {
    success: { output: 'Closed tab 123' },
    error: { error: 'tabs_close: tabId required.' },
  },
  read_console_messages: {
    success: { output: '[error] TypeError: Cannot read properties of undefined\n[warn] Deprecated API used' },
  },
  read_network_requests: {
    success: { output: 'GET https://example.test/api/jobs 200\nPOST https://example.test/apply 422' },
  },
  resize_window: {
    success: { output: 'Resized window to 1280x900' },
  },
  turn_answer_start: {
    success: { output: 'OK' },
  },
  javascript_tool: {
    success: { output: '{"clicked":true,"text":"Continue"}' },
    error: { error: 'JavaScript execution error: Cannot read properties of null' },
  },
  view_screenshot: {
    success: {
      output: 'Screenshot screenshot_1',
      base64Image: '<image base64 omitted>',
      imageFormat: 'jpeg',
    },
    error: { error: 'Screenshot not found: screenshot_1' },
  },
  file_upload: {
    success: { output: 'Uploaded profile/resume.pdf to element 42' },
    error: { error: 'File does not exist or is not readable: profile/resume.pdf' },
  },
  get_info: {
    success: { output: 'Expected salary: $90,000' },
    error: { error: 'not found' },
  },
  escalate: {
    success: { output: 'Escalation sent: missing required data.' },
  },
  run_script: {
    success: {
      output: 'run_script summary: 3 ok, 0 failed\n1. form_input ok: Set email...\n2. form_input ok: Set name...\n3. computer ok: Clicked element 9',
      structured: {
        summary: '3 ok, 0 failed',
        okCount: 3,
        failCount: 0,
        total: 3,
        results: [],
      },
    },
  },
  verify_action: {
    success: {
      output: 'verify_action ok: URL changed to https://example.test/next',
      structured: { ok: true, evidence: 'https://example.test/next', polledMs: 412 },
    },
    timeout: {
      output: 'verify_action timeout: condition not observed',
      structured: { ok: false, evidence: '', polledMs: 3000 },
    },
  },
};

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'");
}

function stripTags(html) {
  return decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attrValue(tag, name) {
  const pattern = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = tag.match(pattern);
  return match ? decodeEntities(match[2] ?? match[3] ?? match[4] ?? '') : '';
}

function hasAttr(tag, name) {
  return new RegExp(`\\s${name}(\\s|=|>|/)`, 'i').test(tag);
}

function labelFor(html, idOrName) {
  if (!idOrName) return '';
  const escaped = idOrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const byFor = html.match(new RegExp(`<label\\b[^>]*\\sfor\\s*=\\s*["']?${escaped}["']?[^>]*>([\\s\\S]*?)<\\/label>`, 'i'));
  if (byFor) return stripTags(byFor[1]);
  return '';
}

function inferLabel(html, tag) {
  const explicit = attrValue(tag, 'aria-label') || attrValue(tag, 'placeholder') || attrValue(tag, 'title');
  if (explicit) return explicit;
  const id = attrValue(tag, 'id');
  const name = attrValue(tag, 'name');
  return labelFor(html, id) || labelFor(html, name) || name || id || '';
}

function summarizeHtml(html, { url, mode }) {
  const cleanHtml = String(html || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');
  const title = stripTags(cleanHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  let ref = 1;
  const fields = [];
  const buttons = [];
  const links = [];

  for (const match of cleanHtml.matchAll(/<(input|select|textarea)\b[^>]*>/gi)) {
    const tag = match[0];
    const tagName = match[1].toLowerCase();
    const type = (attrValue(tag, 'type') || tagName).toLowerCase();
    const label = inferLabel(cleanHtml, tag);
    fields.push({
      ref: ref++,
      kind: type === 'email' || type === 'tel' || type === 'password' ? type : tagName === 'select' ? 'select' : tagName === 'textarea' ? 'text' : type,
      label,
      required: hasAttr(tag, 'required') || attrValue(tag, 'aria-required') === 'true',
      disabled: hasAttr(tag, 'disabled'),
      value: attrValue(tag, 'value'),
      raw: tag,
    });
  }

  for (const match of cleanHtml.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>|<input\b[^>]*type\s*=\s*["']?(submit|button|reset)["']?[^>]*>/gi)) {
    const tag = match[0];
    const text = match[2] ? stripTags(match[2]) : attrValue(tag, 'value');
    buttons.push({
      ref: ref++,
      kind: 'button',
      label: text || inferLabel(cleanHtml, tag) || 'button',
      disabled: hasAttr(tag, 'disabled'),
      raw: tag,
    });
  }

  for (const match of cleanHtml.matchAll(/<a\b[^>]*href\s*=\s*["'][^"']+["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const tag = match[0];
    links.push({
      ref: ref++,
      kind: 'link',
      label: stripTags(match[1]) || attrValue(tag, 'aria-label') || attrValue(tag, 'href'),
      raw: tag,
    });
  }

  if (mode === 'full') {
    const lines = [];
    for (const f of fields) lines.push(`[${f.ref}]<input type=${f.kind}${f.label ? ` aria-label=${JSON.stringify(f.label)}` : ''}${f.required ? ' required=true' : ''}${f.value ? ` value=${JSON.stringify(f.value)}` : ''} />`);
    for (const b of buttons) lines.push(`[${b.ref}]<button>${b.label}</button>`);
    for (const l of links) lines.push(`[${l.ref}]<a>${l.label}</a>`);
    const pageText = stripTags(cleanHtml).slice(0, 3000);
    lines.push('');
    lines.push(pageText);
    lines.push('');
    lines.push(`URL: ${url} | Viewport: 1200x725 | Interactive elements: ${fields.length + buttons.length + links.length} | mode=full`);
    return { title, output: lines.join('\n') };
  }

  if (mode === 'actions') {
    const lines = [`URL: ${url}`, `TITLE: ${title || '(none)'}`, '', 'ACTIONS:'];
    for (const f of fields) lines.push(`  [${f.ref}] ${f.kind} "${f.label || '(unlabeled)'}"${f.required ? ' required' : ''}${f.disabled ? ' disabled' : ''}`);
    for (const b of buttons) lines.push(`  [${b.ref}] button "${b.label}"${b.disabled ? ' disabled' : ''}`);
    for (const l of links) lines.push(`  [${l.ref}] link "${l.label}"`);
    lines.push('', 'mode=actions | max_chars not applied to mode=actions; call mode=full for the raw DOM tree.');
    return { title, output: lines.join('\n') };
  }

  const missingRequired = fields.filter(f => f.required && !f.value && !f.disabled);
  const lines = [`PAGE: ${title || '(untitled)'}`, `URL: ${url}`, '', 'FIELDS:'];
  if (fields.length === 0) lines.push('  (none)');
  for (const f of fields) {
    lines.push(`  [${f.ref}] ${f.kind} "${f.label || '(unlabeled)'}"${f.required ? ' required' : ''}${f.disabled ? ' disabled' : ''}${f.value ? ` value="${f.value}"` : ' empty'}`);
  }
  lines.push('', 'BUTTONS/LINKS:');
  const actions = [...buttons, ...links];
  if (actions.length === 0) lines.push('  (none)');
  for (const a of actions) {
    lines.push(`  [${a.ref}] ${a.kind} "${a.label}"${a.disabled ? ' disabled' : ''}`);
  }
  lines.push('', 'ERRORS:');
  lines.push('  (none detected by offline HTML parser)');
  lines.push('', 'BLOCKER:');
  lines.push(missingRequired.length ? `  Missing required fields: ${missingRequired.map(f => f.label || f.ref).join(', ')}` : '  none obvious');
  lines.push('', 'NEXT SAFE ACTION:');
  lines.push(missingRequired[0] ? `  Fill [${missingRequired[0].ref}] "${missingRequired[0].label || '(unlabeled)'}".` : '  Inspect available actions and proceed.');
  lines.push('', 'mode=summary | generated by offline pasted-HTML test harness; live extension CDP refs may differ.');
  return { title, output: lines.join('\n') };
}

function buildMessages({ task, html, url, mode, stage }) {
  const messages = [{ role: 'user', content: task }];
  if (stage === 'initial') return { messages, readPageOutput: null };

  const { output } = summarizeHtml(html, { url, mode });
  const toolUseId = 'toolu_test_read_page_1';
  messages.push({
    role: 'assistant',
    content: [{ type: 'tool_use', id: toolUseId, name: 'read_page', input: { mode } }],
  });
  messages.push({
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: toolUseId, content: output }],
  });
  return { messages, readPageOutput: output };
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(usage());
  process.exit(0);
}

let html = '';
if (args.stdin) {
  html = await readStdin();
} else if (args.htmlPath) {
  html = await fs.readFile(args.htmlPath, 'utf8');
}

if (args.stage !== 'initial' && !html.trim()) {
  throw new Error('Provide HTML with --html <file> or --stdin, or use --stage initial.');
}

const providerConfig = { ...(PROVIDER_CONFIGS[args.provider] || PROVIDER_CONFIGS.anthropic) };
if (args.model) providerConfig.model = args.model;

const { messages, readPageOutput } = buildMessages({
  task: args.task,
  html,
  url: args.url,
  mode: args.mode,
  stage: args.stage,
});

const originalWarn = console.warn;
console.warn = (...parts) => {
  if (String(parts[0] || '').includes('[DomainSkills] Could not load domain-skills.json')) return;
  originalWarn(...parts);
};
const { buildLLMRequestPayloadPreview } = await import('./src/background/modules/api.js');
console.warn = originalWarn;

const preview = buildLLMRequestPayloadPreview({
  messages,
  currentUrl: args.url,
  useStreaming: args.stream,
  configOverride: providerConfig,
  disableTools: args.noTools === true,
  includeToolNames: args.onlyTools,
  excludeToolNames: args.excludeTools,
});

if (args.showTools || args.showToolOutputs) {
  const toolsForDisplay = preview.tools.map(tool => ({
    name: tool.name,
    description: String(tool.description || '').split('\n')[0],
    required: tool.input_schema?.required || [],
    properties: Object.keys(tool.input_schema?.properties || {}),
    sampleOutput: TOOL_OUTPUT_EXAMPLES[tool.name] || {
      success: { output: 'Tool returns { output: string } on success or { error: string } on failure.' },
    },
  }));
  const output = args.showToolOutputs ? toolsForDisplay : toolsForDisplay.map(({ sampleOutput, ...tool }) => tool);
  const json = JSON.stringify(output, null, 2);
  if (args.outPath) {
    await fs.writeFile(args.outPath, json + '\n', 'utf8');
    console.log(`Wrote tool inspection: ${args.outPath}`);
  } else {
    console.log(json);
  }
  process.exit(0);
}

const artifact = {
  generatedAt: new Date().toISOString(),
  note: 'Dry run only. No LLM call was made.',
  provider: preview.provider,
  model: preview.model,
  apiUrl: preview.apiUrl,
  toolCount: preview.toolCount,
  toolNames: preview.toolNames,
  simulatedReadPageOutput: readPageOutput,
  requestBody: preview.requestBody,
};

const json = JSON.stringify(artifact, null, 2);
if (args.outPath) {
  await fs.writeFile(args.outPath, json + '\n', 'utf8');
}

console.log(`Provider: ${artifact.provider}`);
console.log(`Model: ${artifact.model}`);
console.log(`Tools sent: ${artifact.toolCount} (${artifact.toolNames.join(', ')})`);
console.log(`Messages sent: ${artifact.requestBody.messages?.length ?? artifact.requestBody.contents?.length ?? 'provider-specific'}`);
if (args.outPath) {
  console.log(`Wrote payload: ${args.outPath}`);
} else {
  console.log(json);
}
