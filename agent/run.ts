import '../scripts/env';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { findEpisode, loadExcludeIds } from '@upvoted/features/episodes';
import { produceEpisode } from '@upvoted/features/produce';
import { checkScript, type Selection } from '@upvoted/features/script';
import { selectionTime, selectStories } from '@upvoted/features/stories';
import { episodeDate } from '@upvoted/lib/dates';
import { describeStorage } from '@upvoted/lib/storage';
import { EpisodeDateSchema, type StoryRef } from '@upvoted/types';
import { SERVER_NAME, type Submission, writerTools } from './tools';

/**
 * Makes one episode, start to finish: picks the day's three stories, has Claude Code (through the
 * Agent SDK, on the Claude subscription in CLAUDE_CODE_OAUTH_TOKEN) read them and write the
 * script, then voices, mixes and publishes it. A Vercel Sandbox runs it for each episode (see
 * packages/features/episodes/sandbox.ts); run it locally with
 * `node --import tsx agent/run.ts [--date YYYY-MM-DD] [--force]`.
 */

/** Sonnet 5.5 is the best value for this job, at medium effort, as Charles asked on Nov 3. */
const MODEL = 'claude-sonnet-5-5';
const EFFORT = 'medium';
/** The backstop for a runaway session. A normal episode takes a few dozen turns. */
const MAX_TURNS = 120;

const WEB_TOOLS = ['WebSearch', 'WebFetch'];
const OWN_TOOLS = ['get_article', 'get_comments', 'get_replies', 'check_script', 'submit_script'];

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { date: { type: 'string' }, force: { type: 'boolean', default: false } },
  });
  const date = values.date ?? episodeDate(new Date());
  if (!EpisodeDateSchema.safeParse(date).success) throw new Error(`Bad --date ${date}`);
  const force = values.force ?? false;
  console.log(`Episode ${date}${force ? ' (forced)' : ''}, using ${describeStorage()}`);
  logGatewayCredential();

  if (!force && (await findEpisode(date)) !== null) {
    console.log(`${date} is already published; nothing to do.`);
    return;
  }

  const at = selectionTime(date, new Date());
  const stories = await selectStories(at, await loadExcludeIds(at));
  const selection: Selection = { date, ids: stories.map((story) => story.id) };
  console.log(`Stories: ${stories.map((story) => `${story.id} ${story.title}`).join(' | ')}`);

  const submission: Submission = { script: null };
  await write(date, force, stories, selection, submission);
  const submitted = submission.script;
  if (!submitted) throw new Error('The writer finished without submitting a script');
  // submit_script checked it, but nothing is published on a script that doesn't pass.
  const problems = checkScript(submitted.script, submitted.storyIds, selection);
  if (problems.length > 0) throw new Error(`The script has problems:\n- ${problems.join('\n- ')}`);

  const record = await produceEpisode(submitted.script, submitted.storyIds);
  console.log(
    `Published ${record.date}: "${record.title}", ${Math.round(record.audio.durationSec)}s, ` +
      `${record.audio.url}`,
  );
}

/** Runs Claude Code on the episode until it submits a script (or gives up). */
async function write(
  date: string,
  force: boolean,
  stories: StoryRef[],
  selection: Selection,
  submission: Submission,
): Promise<void> {
  const instructions = readFileSync(new URL('./instructions.md', import.meta.url), 'utf8');
  const counts = new Map<string, number>();
  const started = Date.now();
  const env = claudeEnv();

  for await (const message of query({
    prompt: episodePrompt(date, force, stories),
    options: {
      model: MODEL,
      effort: EFFORT,
      maxTurns: MAX_TURNS,
      systemPrompt: instructions,
      // Only the web tools and our own: no shell, no files.
      tools: WEB_TOOLS,
      mcpServers: { [SERVER_NAME]: writerTools(selection, submission) },
      allowedTools: [...WEB_TOOLS, ...OWN_TOOLS.map((name) => `mcp__${SERVER_NAME}__${name}`)],
      permissionMode: 'dontAsk',
      // No CLAUDE.md, settings or skills from the repo or the machine.
      settingSources: [],
      cwd: await mkdtemp(join(tmpdir(), 'upvoted-')),
      persistSession: false,
      env,
    },
  })) {
    if (message.type === 'system' && message.subtype === 'init') {
      console.log(`Claude Code: ${message.model}, credential ${describeCredential(env)}`);
    } else if (message.type === 'assistant') {
      for (const block of message.message.content) {
        if (block.type !== 'tool_use') continue;
        const name = block.name.replace(`mcp__${SERVER_NAME}__`, '');
        counts.set(name, (counts.get(name) ?? 0) + 1);
        console.log(`  ${name} ${summarize(block.input)}`);
      }
    } else if (message.type === 'result') {
      const minutes = ((Date.now() - started) / 60_000).toFixed(1);
      const tools = [...counts].map(([name, n]) => `${n} ${name}`).join(', ');
      // Tokens and the SDK's cost estimate, for comparing runs; a subscription isn't billed per token.
      console.info(
        `upvoted usage: ${message.subtype} after ${message.num_turns} turns, ${minutes} min; ` +
          `${message.usage.input_tokens} input tokens (${message.usage.cache_read_input_tokens} ` +
          `cache reads), ${message.usage.output_tokens} output tokens, ` +
          `~$${message.total_cost_usd.toFixed(2)} at API prices; ${tools}`,
      );
      if (message.subtype !== 'success') {
        throw new Error(`The writer stopped: ${message.subtype} ${message.errors.join('; ')}`);
      }
      if (message.is_error) throw new Error(`The writer failed: ${message.result}`);
    }
  }
}

/** The message that starts the writer: the date and the stories, biggest first. */
function episodePrompt(date: string, force: boolean, stories: StoryRef[]): string {
  const list = stories.map((story, i) =>
    JSON.stringify({
      segment: i + 1,
      id: story.id,
      title: story.title,
      url: story.url,
      hnUrl: `https://news.ycombinator.com/item?id=${story.id}`,
      points: story.points,
      comments: story.numComments,
    }),
  );
  return [
    `Produce the Upvoted episode for ${date}.` +
      (force ? ' It was published before; this run makes it again and replaces it.' : ''),
    "Today's stories, biggest first, which is the running order:",
    ...list,
  ].join('\n');
}

/**
 * Claude Code's environment. It prefers an API key to the subscription token, so with
 * CLAUDE_CODE_OAUTH_TOKEN set, any API key is left out and the run is on the subscription.
 */
function claudeEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    CLAUDE_AGENT_SDK_CLIENT_APP: 'upvoted',
  };
  if (env.CLAUDE_CODE_OAUTH_TOKEN) {
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  return env;
}

function describeCredential(env: Record<string, string | undefined>): string {
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return 'CLAUDE_CODE_OAUTH_TOKEN (subscription)';
  if (env.ANTHROPIC_API_KEY) return 'ANTHROPIC_API_KEY';
  return 'the local Claude Code login';
}

/** Which credential the voices will use for AI Gateway, and how long an OIDC token has left. */
function logGatewayCredential(env: NodeJS.ProcessEnv = process.env): void {
  const token = env.VERCEL_OIDC_TOKEN;
  if (env.AI_GATEWAY_API_KEY) console.log('AI Gateway: AI_GATEWAY_API_KEY');
  else if (!token) console.warn('AI Gateway: no credential, so voicing will fail');
  else console.log(`AI Gateway: OIDC token, ${tokenMinutesLeft(token)} min left`);
}

function tokenMinutesLeft(token: string): number | string {
  try {
    const payload = Buffer.from(token.split('.')[1] ?? '', 'base64url').toString();
    const { exp } = JSON.parse(payload) as { exp: number };
    return Math.round((exp * 1000 - Date.now()) / 60_000);
  } catch {
    return '?';
  }
}

/** A tool call's input, cut short for the log. */
function summarize(input: unknown): string {
  const text = JSON.stringify(input) ?? '';
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
