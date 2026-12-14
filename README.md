# upvoted

A daily, AI-generated podcast of the three biggest Hacker News stories, in about twelve minutes:
a host brings in a correspondent for each story, who explains what happened and what the HN
thread is arguing about. Listen at
**[upvoted.dev](https://upvoted.dev)**, which plays the latest episode.

It runs on Vercel (Functions, Cron, Sandbox and Blob). Claude Code writes the script, on a Claude
subscription through the Claude Agent SDK, researching beyond the stories when it helps, and
Gemini voices it. Upvoted is not affiliated with Hacker News or Y Combinator.

See [AGENTS.md](AGENTS.md) for the layout, the commands and the conventions.

## How it runs

Every morning between 09:00 and 09:59 UTC (4–5am Eastern), a Vercel Cron Job
(`/api/cron/daily-episode`) starts a run for today's date in New York, unless that day's episode is
already published, in which case it does nothing and spends nothing. Each run gets its own Vercel
Sandbox, because writing takes longer than a function may run. There, `agent/run.ts`:

1. picks the three biggest Hacker News stories of the 24 hours before 09:00 UTC,
2. has Claude Code read each article and the top of its comment thread, and search the web when it
   helps, following the job and style guide in [`agent/instructions.md`](agent/instructions.md),
3. checks the script, then voices it, mixes it, and adds a new entry to `index.json` in Blob,
   which the site reads.

Run it by hand, or for another day:

```sh
curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://upvoted.dev/api/episode
curl -X POST -H "Authorization: Bearer $CRON_SECRET" "https://upvoted.dev/api/episode?date=2026-11-03"
# Make a published day's episode again, replacing it:
curl -X POST -H "Authorization: Bearer $CRON_SECRET" "https://upvoted.dev/api/episode?force=1"
```

It answers `{ "date": "...", "force": false, "status": "started", "runId": "..." }`, where `runId`
is the sandbox's name, or `"status": "already published"` when there was nothing to do. Follow the
run in the Vercel dashboard's Sandboxes: its log shows every tool call, then the voicing, the mix
and the publish. On a preview deployment the same call writes only under `preview/` in Blob, so
it can't touch the live episode (previews are behind Vercel Authentication, so add a protection
bypass header or use the dashboard's share link).

## One-time setup

Add these in the Vercel project's Environment Variables, for Production and Preview:

- **`CLAUDE_CODE_OAUTH_TOKEN`**: run `claude setup-token` on a machine with Claude Code, sign in
  with the Claude account whose subscription should pay for the writing, and copy the token it
  prints. It lasts a year.
- **`GEMINI_API_KEY`**: create a key at [Google AI Studio](https://aistudio.google.com/apikey).
  The free tier covers an episode a day; the voice step paces itself for it.

The public Blob store (`BLOB_READ_WRITE_TOKEN`) and `CRON_SECRET` are already set up. The project
builds from the repo root (Root Directory empty), where `vercel.ts` configures the Next.js site and
the Cron Job. Use Node.js 24. Nothing uses AI Gateway, so it needs no credits.

## Running locally

Node 24 and pnpm (`corepack enable`).

```sh
pnpm install
vercel link && vercel env pull     # writes .env.local, with VERCEL_ENV=development
pnpm produce                       # today's episode, end to end
pnpm produce --date 2026-11-03 --force
```

`pnpm produce` uses `CLAUDE_CODE_OAUTH_TOKEN` when it's set, or your own Claude Code login. Because
`vercel env pull` sets `VERCEL_ENV=development`, local runs read and write under `preview/`, never
the live files.

`pnpm episode` redoes the audio of a saved script: it voices, mixes and publishes
`episodes/<date>/script.json`, and with `UPVOTED_FAKE_VOICES=1` it uses tones instead of Gemini.
`pnpm dev` serves the site from whichever store is configured.

## Changing the voices

The cast and their voices are in `packages/lib/config.ts`:

- `cast.host` and `cast.correspondents[]` each have a `name` and a `voice`, a Gemini prebuilt
  voice name such as `Kore` or `Puck`. Correspondent `i` covers story `i`.
- `tts.model` is the Gemini API speech model, and `tts.style` the show-wide speaking style.

Try a change on a saved script with `pnpm episode --until mix`. The cast's names and the show's
style also appear in `agent/instructions.md`; change both together.
