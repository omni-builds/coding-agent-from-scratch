import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { FINDINGS_DIR, saveFinding } from '../context/store.js';
import type { ContentBlock, ToolResultBlock } from '../types.js';

const REQUIRES_APPROVAL = new Set(['write_file']);

type ToolHandler = (input: any) => string | Promise<string>;
export type Confirm = (message: string) => Promise<boolean>;

const toolsImplementation: Record<string, ToolHandler> = {
  log_text: ({ text }: { text: string }) => {
    console.log(text);
    return 'logged';
  },
  get_current_time: () => new Date().toISOString(),
  read_file: async ({ path }: { path: string }) => {
    const fullPath = resolve(process.cwd(), path);
    const rel = relative(process.cwd(), fullPath);
    // Keep the model inside the project directory.
    if (rel.startsWith('..') || resolve(rel) === rel) {
      throw new Error('Path is outside the project directory');
    }
    return readFile(fullPath, 'utf-8');
  },
  save_finding: ({ title, description, body }: { title: string; description: string; body: string }) =>
    saveFinding(title, description, body),
  write_file: async ({ path, content }: { path: string; content: string }) => {
    const fullPath = resolve(process.cwd(), path);
    const rel = relative(process.cwd(), fullPath);
    if (rel.startsWith('..') || resolve(rel) === rel) {
      throw new Error('Path is outside the project directory');
    }
    // macOS and Windows file systems ignore case, so .Agent/Findings is the same folder.
    const fold = (p: string) => (process.platform === 'darwin' ? p.toLowerCase() : p);
    const fromFindings = relative(fold(resolve(FINDINGS_DIR)), fold(fullPath));
    if (!fromFindings.startsWith('..') && resolve(fromFindings) !== fromFindings) {
      throw new Error(
        `Use save_finding to save results in ${FINDINGS_DIR}/. write_file cannot write there.`,
      );
    }
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, 'utf-8');
    return `Wrote ${content.length} characters to ${path}`;
  },
};

export const runTools = async (
  blocks: ContentBlock[],
  confirm: Confirm,
): Promise<ToolResultBlock[]> => {
  const results: ToolResultBlock[] = [];

  for (const block of blocks) {
    if (block.type !== 'tool_use') continue;

    try {
      const handler = toolsImplementation[block.name];
      if (!handler) throw new Error(`Unknown tool: ${block.name}`);

      console.log(
        `[tool] ${block.name} ${JSON.stringify(block.input).slice(0, 200)}`,
      );

      if (REQUIRES_APPROVAL.has(block.name)) {
        if (!(await confirm('Allow this tool call?'))) {
          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: 'The user denied permission to run this tool.',
            is_error: true,
          });
          continue;
        }
      }

      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: await handler(block.input),
      });
    } catch (err) {
      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: err instanceof Error ? err.message : String(err),
        is_error: true,
      });
    }
  }

  return results;
};
