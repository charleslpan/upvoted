import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { checkScript, type Selection } from '@upvoted/features/script';
import { getArticle, getComments, getReplies } from '@upvoted/features/stories';
import { z } from 'zod';
import { type ScriptInput, ScriptInputSchema } from './lib/script-input';

/**
 * The writer's own tools, served to Claude Code in-process as the `upvoted` MCP server. Each is a
 * thin wrapper over @upvoted/features. Claude Code's WebSearch and WebFetch sit beside them.
 */

export const SERVER_NAME = 'upvoted';

/** What the writer handed in: the script that passed the check, or null before it does. */
export interface Submission {
  script: ScriptInput | null;
}

export function writerTools(selection: Selection, submission: Submission) {
  return createSdkMcpServer({
    name: SERVER_NAME,
    version: '1.0.0',
    tools: [
      tool(
        'get_article',
        "Reads a story's linked article (its readable text, up to about 8,000 words) and the " +
          "post's own text, for Ask HN and Show HN. When the article cannot be read, " +
          'articleError says why.',
        { id: z.int().positive().describe('The HN story id') },
        ({ id }) => json(() => getArticle(id)),
      ),
      tool(
        'get_comments',
        "Reads a story's top-level comments in Hacker News's own ranking order, best first, a " +
          'page at a time. Usernames are left out. Each comment has its id and how many replies ' +
          'it has; pass nextCursor back as cursor for the next page.',
        {
          id: z.int().positive().describe('The HN story id'),
          limit: z.int().min(1).max(30).optional().describe('Comments per page, default 12'),
          cursor: z.string().optional().describe("A previous page's nextCursor"),
        },
        ({ id, limit, cursor }) => json(() => getComments(id, { limit, cursor })),
      ),
      tool(
        'get_replies',
        "Reads a comment's top replies in Hacker News's own order. Usernames are left out. Use " +
          'it where a thread is contested or a reply adds something.',
        {
          commentId: z.int().positive().describe('The comment id from get_comments or get_replies'),
          limit: z.int().min(1).max(10).optional().describe('Replies to read, default 5'),
        },
        ({ commentId, limit }) =>
          json(async () => ({ replies: await getReplies(commentId, { limit }) })),
      ),
      tool(
        'check_script',
        'Checks a finished script without submitting it: the running order, who speaks where, ' +
          'no URLs, digits or markdown in the text, allowed cues, the word budgets, and that it ' +
          "covers exactly the episode's stories. Returns ok, or the problems to fix.",
        ScriptInputSchema.shape,
        ({ script, storyIds }) =>
          json(async () => {
            const problems = checkScript(script, storyIds, selection);
            console.log(
              `check_script: ${problems.length === 0 ? 'ok' : `${problems.length} problems`}`,
            );
            return problems.length === 0 ? { ok: true } : { ok: false, problems };
          }),
      ),
      tool(
        'submit_script',
        'Hands in the finished script for voicing and publishing, once check_script returns ok. ' +
          'It checks the script again and refuses it with the problems if any remain. Call it ' +
          'once; after it accepts, your work is done.',
        ScriptInputSchema.shape,
        ({ script, storyIds }) =>
          json(async () => {
            const problems = checkScript(script, storyIds, selection);
            if (problems.length > 0) {
              console.log(`submit_script: refused, ${problems.length} problems`);
              return { accepted: false, problems };
            }
            submission.script = { script, storyIds };
            console.log('submit_script: accepted');
            return { accepted: true };
          }),
      ),
    ],
  });
}

/** A tool's result as JSON text, or its error as a tool error the model can read and work around. */
async function json(run: () => Promise<unknown>) {
  try {
    return { content: [{ type: 'text' as const, text: JSON.stringify(await run()) }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: 'text' as const, text: `Error: ${message}` }], isError: true };
  }
}
