/**
 * Google Gemini API provider (AI Studio).
 *
 * Endpoint: https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
 * Auth: x-goog-api-key: <Google AI Studio API key>
 *
 * The extension keeps Anthropic content blocks internally. This adapter converts them
 * to Gemini contents/tools at the boundary and normalizes Gemini responses back to the
 * same { content, stop_reason, usage } shape used by the agent loop.
 */

import { BaseProvider } from './base-provider.js';

export class GeminiProvider extends BaseProvider {
  getName() {
    return 'gemini';
  }

  static matchesUrl(baseUrl) {
    return /generativelanguage\.googleapis\.com|ai\.google\.dev/i.test(baseUrl || '');
  }

  isClaudeModel() {
    return false;
  }

  async getHeaders() {
    return {
      'Content-Type': 'application/json',
      'x-goog-api-key': this.config.apiKey || '',
    };
  }

  buildUrl(_useStreaming) {
    const root = (this.config.apiBaseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
    const model = encodeURIComponent(this.config.model || 'gemini-3-flash-preview');
    return `${root}/models/${model}:generateContent`;
  }

  _systemInstruction(systemPrompt) {
    const blocks = typeof systemPrompt === 'string'
      ? (systemPrompt ? [{ type: 'text', text: systemPrompt }] : [])
      : (systemPrompt || []);
    const text = blocks
      .map((block) => block?.text || '')
      .filter(Boolean)
      .join('\n\n');
    return text ? { parts: [{ text }] } : undefined;
  }

  _imagePart(source) {
    return {
      inlineData: {
        mimeType: source?.media_type || 'image/jpeg',
        data: source?.data || '',
      },
    };
  }

  _toolResultText(block) {
    if (typeof block.content === 'string') return block.content;
    if (!Array.isArray(block.content)) return '';
    return block.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text || '')
      .filter(Boolean)
      .join('\n');
  }

  _appendToolResultImages(parts, block) {
    if (!Array.isArray(block.content)) return;
    for (const part of block.content) {
      if (part.type === 'image') parts.push(this._imagePart(part.source));
    }
  }

  _toGeminiContents(messages) {
    const contents = [];
    const toolNameById = new Map();

    for (const msg of messages || []) {
      const role = msg.role === 'assistant' ? 'model' : 'user';

      if (role === 'model' && Array.isArray(msg._rawGeminiParts)) {
        for (const part of msg._rawGeminiParts) {
          if (part.functionCall?.id && part.functionCall?.name) {
            toolNameById.set(part.functionCall.id, part.functionCall.name);
          }
        }
        contents.push({ role, parts: msg._rawGeminiParts });
        continue;
      }

      if (typeof msg.content === 'string') {
        contents.push({ role, parts: [{ text: msg.content }] });
        continue;
      }

      const parts = [];
      for (const block of msg.content || []) {
        if (block.type === 'text') {
          if (block.text) parts.push({ text: block.text });
        } else if (block.type === 'image') {
          parts.push(this._imagePart(block.source));
        } else if (block.type === 'tool_use') {
          if (block.id) toolNameById.set(block.id, block.name);
          const functionCall = {
            name: block.name,
            args: block.input || {},
          };
          if (block.id) functionCall.id = block.id;
          parts.push({ functionCall });
        } else if (block.type === 'tool_result') {
          const name = toolNameById.get(block.tool_use_id) || 'tool_result';
          const functionResponse = {
            name,
            response: { output: this._toolResultText(block) || '(no text output)' },
          };
          if (block.tool_use_id) functionResponse.id = block.tool_use_id;
          parts.push({ functionResponse });
          this._appendToolResultImages(parts, block);
        }
      }

      if (parts.length > 0) {
        contents.push({ role, parts });
      }
    }

    return contents.length > 0 ? contents : [{ role: 'user', parts: [{ text: '' }] }];
  }

  _normalizeSchema(schema) {
    if (!schema || typeof schema !== 'object') return { type: 'object' };
    const out = {};

    let type = schema.type;
    if (Array.isArray(type)) {
      type = type.includes('string') ? 'string' : type[0];
    }
    if (!type) {
      if (schema.properties) type = 'object';
      else if (schema.items) type = 'array';
    }
    if (type) out.type = String(type).toLowerCase();

    if (schema.description) out.description = schema.description;
    if (schema.enum) out.enum = schema.enum;
    if (schema.format) out.format = schema.format;
    if (schema.nullable !== undefined) out.nullable = schema.nullable;
    if (Array.isArray(schema.required)) out.required = schema.required;

    if (schema.properties && typeof schema.properties === 'object') {
      out.properties = {};
      for (const [key, value] of Object.entries(schema.properties)) {
        out.properties[key] = this._normalizeSchema(value);
      }
    }

    if (schema.items) out.items = this._normalizeSchema(schema.items);
    for (const key of ['minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum']) {
      if (schema[key] !== undefined) out[key] = schema[key];
    }

    return out;
  }

  _toGeminiTools(tools) {
    if (!tools || tools.length === 0) return undefined;
    return [{
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description || '',
        parameters: this._normalizeSchema(tool.input_schema || { type: 'object' }),
      })),
    }];
  }

  buildRequestBody(messages, systemPrompt, tools, _useStreaming) {
    const body = {
      contents: this._toGeminiContents(messages),
      generationConfig: {
        maxOutputTokens: this.config.maxTokens || 8192,
      },
    };

    const systemInstruction = this._systemInstruction(systemPrompt);
    if (systemInstruction) body.systemInstruction = systemInstruction;

    const geminiTools = this._toGeminiTools(tools);
    if (geminiTools) body.tools = geminiTools;

    return body;
  }

  _normalizeUsage(usageMetadata) {
    if (!usageMetadata) return null;
    return {
      input_tokens: usageMetadata.promptTokenCount || 0,
      output_tokens: usageMetadata.candidatesTokenCount || 0,
      total_tokens: usageMetadata.totalTokenCount || 0,
    };
  }

  _normalizeParts(parts, finishReason) {
    const content = [];
    for (const part of parts || []) {
      if (part.text) {
        content.push({ type: 'text', text: part.text });
      } else if (part.functionCall) {
        content.push({
          type: 'tool_use',
          id: part.functionCall.id || `gemini_${Date.now()}_${content.length}`,
          name: part.functionCall.name,
          input: part.functionCall.args || {},
        });
      }
    }

    if (content.length === 0) content.push({ type: 'text', text: '' });

    let stopReason = 'end_turn';
    if (content.some((block) => block.type === 'tool_use')) stopReason = 'tool_use';
    else if (finishReason === 'MAX_TOKENS') stopReason = 'max_tokens';

    return { content, stop_reason: stopReason };
  }

  normalizeResponse(response) {
    const candidate = response?.candidates?.[0] || {};
    const parts = candidate.content?.parts || [];
    const normalized = this._normalizeParts(parts, candidate.finishReason);
    return {
      ...normalized,
      usage: this._normalizeUsage(response?.usageMetadata),
      _rawGeminiParts: parts.length > 0 ? parts : undefined,
    };
  }

  async handleStreaming(response, _onTextChunk, _log) {
    const json = await response.json();
    return this.normalizeResponse(json);
  }
}
