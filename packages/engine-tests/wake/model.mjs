// @ts-check
import { createServer } from 'node:http';

/**
 * A stand-in for the Claude API with a script instead of a model: it opens `plan.md` when asked to,
 * and when Claude Code is woken for a comment it reads the requests and answers in the thread. Asked for two
 * writers, it starts two subagents, and each writes the section that its brief names.
 */
const TOOL = 'mcp__plugin_doc-canvas_studio__';

/**
 * @typedef {{ type: string, text?: string, name?: string }} Block
 * @typedef {{ role: string, content: string | Block[] }} Message
 * @typedef {{ messages?: Message[], tools?: unknown[], stream?: boolean, model?: string }} Request
 * @typedef {{ tool: string, input: object }} Use A tool of the plugin, or one of Claude Code with `/` before it.
 * @typedef {{ text: string } | Use | Use[]} Answer
 */

/**
 * Starts the model on a free port. The two writers have written and then wait for `endWriters`, since a script
 * is so quick that they could be gone before anybody looks.
 * @returns {Promise<{ url: string, endWriters: () => void, close: () => void }>}
 */
export async function startModel() {
  /** The thread Claude was last woken for. */
  let threadId = '';
  let endWriters = () => {};
  /** @type {Promise<void>} */
  const areSeen = new Promise((resolve) => (endWriters = resolve));

  /** @param {Request} request @returns {Answer} */
  function answer({ messages = [], tools = [] }) {
    if (!tools.length) return { text: 'ok' };
    // Claude Code may split what is new over several messages.
    const from = messages.findLastIndex((m) => m.role === 'assistant');
    const last = messages.slice(from + 1).flatMap(blocks);
    if (last.some((b) => b.type === 'tool_result')) {
      const called = messages
        .slice(from, from + 1)
        .flatMap(blocks)
        .find((b) => b.type === 'tool_use')?.name;
      if (called === `${TOOL}open_doc` && /\btwo writers\b/.test(JSON.stringify(messages[0]))) {
        return ['Costs', 'Risks'].map((heading) => ({
          tool: '/Agent',
          input: {
            description: `Write ${heading}`,
            subagent_type: 'doc-canvas:section-writer',
            prompt: `Write the section <${heading}> now.`,
          },
        }));
      }
      if (called !== `${TOOL}get_feedback`) return { text: 'Done.' };
      return { tool: 'reply', input: { path: 'plan.md', threadId, body: 'Answered.' } };
    }
    const text = last.map((b) => b.text ?? '').join('\n');
    const woken = /doc-canvas: not an error[\s\S]*?\(thread ([\w-]+)/.exec(text);
    if (woken?.[1]) {
      threadId = woken[1];
      return { tool: 'get_feedback', input: { path: 'plan.md' } };
    }
    const brief = /Write the section <(\w+)> now/.exec(text)?.[1];
    if (brief) {
      const markdown = [1, 2, 3, 4, 5, 6].map((n) => `${brief} ${n}.`).join('\n\n');
      return { tool: 'write_section', input: { path: 'plan.md', heading: brief, markdown } };
    }
    if (/\bopen plan\b/.test(text)) return { tool: 'open_doc', input: { path: 'plan.md' } };
    return { text: 'Hello.' };
  }

  let ids = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const json = (/** @type {object} */ value) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(value));
    };
    if (!req.url?.includes('/v1/messages')) return json({});
    if (req.url.includes('count_tokens')) return json({ input_tokens: 10 });
    const request = /** @type {Request} */ (JSON.parse(body));
    const said = [answer(request)].flat();
    const last = request.messages?.findLast((m) => m.role === 'assistant');
    if (last && blocks(last).some((b) => b.name === `${TOOL}write_section`)) await areSeen;
    const content = said.map((part) =>
      'tool' in part
        ? {
            type: 'tool_use',
            id: `toolu_${++ids}`,
            name: part.tool.startsWith('/') ? part.tool.slice(1) : TOOL + part.tool,
            input: part.input,
          }
        : { type: 'text', text: part.text },
    );
    const isTool = content[0]?.type === 'tool_use';
    const message = {
      id: `msg_${++ids}`,
      type: 'message',
      role: 'assistant',
      model: request.model,
      content,
      stop_reason: isTool ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    if (!request.stream) return json(message);
    res.setHeader('content-type', 'text/event-stream');
    const send = (/** @type {string} */ type, /** @type {object} */ data) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const { stop_reason, stop_sequence } = message;
    send('message_start', { message: { ...message, content: [], stop_reason: null } });
    for (const [index, block] of content.entries()) {
      const isUse = 'input' in block;
      const empty = isUse ? { ...block, input: {} } : { type: 'text', text: '' };
      const delta = isUse
        ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
        : { type: 'text_delta', text: block.text };
      send('content_block_start', { index, content_block: empty });
      send('content_block_delta', { index, delta });
      send('content_block_stop', { index });
    }
    send('message_delta', { delta: { stop_reason, stop_sequence }, usage: { output_tokens: 5 } });
    send('message_stop', {});
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${address.port}`,
    endWriters,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** @param {Message} message @returns {Block[]} */
function blocks(message) {
  return typeof message.content === 'string'
    ? [{ type: 'text', text: message.content }]
    : message.content;
}
