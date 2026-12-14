import { describe, expect, it } from 'vitest';
import { repoSource, sandboxEnv } from './sandbox';

const required = {
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
  GEMINI_API_KEY: 'gemini',
  BLOB_READ_WRITE_TOKEN: 'blob',
};

describe('sandboxEnv', () => {
  it('names every missing secret', () => {
    expect(() => sandboxEnv({ GEMINI_API_KEY: 'gemini' })).toThrow(
      /CLAUDE_CODE_OAUTH_TOKEN.*BLOB_READ_WRITE_TOKEN/,
    );
  });

  it('copies only what the run needs, so no other credential reaches the sandbox', () => {
    const env = sandboxEnv({
      ...required,
      VERCEL_ENV: 'preview',
      ANTHROPIC_API_KEY: 'would-bill-the-api',
      CRON_SECRET: 'shh',
    });
    expect(env).toEqual({ ...required, VERCEL_ENV: 'preview' });
  });
});

describe('repoSource', () => {
  it('clones the commit the deployment was built from', () => {
    expect(
      repoSource({
        VERCEL_GIT_REPO_OWNER: 'someone',
        VERCEL_GIT_REPO_SLUG: 'fork',
        VERCEL_GIT_COMMIT_SHA: 'abc123',
      }),
    ).toEqual({ type: 'git', url: 'https://github.com/someone/fork.git', revision: 'abc123' });
  });
});
