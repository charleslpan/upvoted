import { getVercelOidcToken } from '@vercel/oidc';
import { Sandbox } from '@vercel/sandbox';
import type { EpisodeRun } from './run';

/**
 * Where an episode is made. Claude Code (through the Agent SDK) researches and writes for ten
 * minutes or more, longer than a Vercel Function may run on Hobby (300 seconds), so each run gets
 * a Vercel Sandbox of its own: a fresh VM that clones this repo at the deployed commit, installs
 * it and runs `agent/run.ts`, which writes, voices, mixes and publishes the episode.
 */

/** A sandbox stops itself after this long. Hobby allows 45 minutes per session. */
const SANDBOX_TIMEOUT_MS = 44 * 60 * 1_000;

/** Variables the run needs, copied from the deployment into the sandbox. */
const REQUIRED_ENV = ['CLAUDE_CODE_OAUTH_TOKEN', 'BLOB_READ_WRITE_TOKEN'] as const;
/**
 * Variables copied when set: the storage prefix, the site's URL for the show notes, and an AI
 * Gateway key, which the voices use instead of the OIDC token when it's there.
 */
const OPTIONAL_ENV = [
  'VERCEL_ENV',
  'NEXT_PUBLIC_SITE_URL',
  'VERCEL_PROJECT_PRODUCTION_URL',
  'AI_GATEWAY_API_KEY',
];

/** The sandbox's environment, or an error naming every required variable that's missing. */
export function sandboxEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const missing = REQUIRED_ENV.filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`Set ${missing.join(', ')} to make episodes`);
  const out: Record<string, string> = {};
  for (const name of [...REQUIRED_ENV, ...OPTIONAL_ENV]) {
    const value = env[name];
    if (value) out[name] = value;
  }
  return out;
}

/** The repo at the commit this deployment was built from (main when that's unknown). */
export function repoSource(env: NodeJS.ProcessEnv = process.env) {
  const owner = env.VERCEL_GIT_REPO_OWNER || 'charleslpan';
  const slug = env.VERCEL_GIT_REPO_SLUG || 'upvoted';
  return {
    type: 'git' as const,
    url: `https://github.com/${owner}/${slug}.git`,
    revision: env.VERCEL_GIT_COMMIT_SHA || 'main',
  };
}

/** The shell command the sandbox runs: install the agent's packages, then make the episode. */
export function sandboxCommand({ date, force }: EpisodeRun): string {
  return [
    'set -euo pipefail',
    // corepack runs the pnpm version pinned in package.json's packageManager.
    'export COREPACK_ENABLE_DOWNLOAD_PROMPT=0',
    // The root package (the agent) and the packages it imports; the site isn't needed.
    'corepack pnpm install --frozen-lockfile --filter "upvoted..."',
    `node --import tsx agent/run.ts --date ${date}${force ? ' --force' : ''}`,
  ].join('\n');
}

/**
 * Starts the run in a new sandbox and returns the sandbox's name without waiting for it: the
 * command runs detached, and its output is in the sandbox's logs on the Vercel dashboard.
 */
export async function startInSandbox(run: EpisodeRun): Promise<string> {
  const sandbox = await Sandbox.create({
    source: repoSource(),
    image: 'vercel/sandbox/node:24',
    resources: { vcpus: 2 },
    timeout: SANDBOX_TIMEOUT_MS,
    // The voices go through AI Gateway, which accepts this deployment's own OIDC token. Vercel
    // rotates it hourly, so it must last until the voicing, about twenty minutes in; agent/run.ts
    // logs how long it has left. AI_GATEWAY_API_KEY, when set, is used instead.
    env: { ...sandboxEnv(), VERCEL_OIDC_TOKEN: await getVercelOidcToken() },
    tags: { app: 'upvoted', date: run.date },
  });
  await sandbox.runCommand({
    cmd: 'bash',
    args: ['-c', sandboxCommand(run)],
    detached: true,
  });
  console.log(`episode ${run.date}: started sandbox ${sandbox.name}`);
  return sandbox.name;
}
