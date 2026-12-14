# Upvoted

A daily podcast of the three biggest Hacker News stories, written by Claude Code. Every morning a
Vercel Cron Job starts a run in a Vercel Sandbox, where `agent/run.ts`:

1. **picks** the day's top stories (`selectStories`),
2. has Claude Code, through the Claude Agent SDK, **read** each article and its comment thread
   (`get_article`, `get_comments`, `get_replies`) and search the web when it helps (Claude
   Code's own `WebSearch` and `WebFetch`),
3. and **write** a script in the style of NPR's _Up First_: one host, a correspondent per story,
   checked with `check_script` and handed in with `submit_script`,
4. then **publishes** it (`produceEpisode`): voices it with Gemini TTS, mixes the episode MP3 and
   adds it to `index.json`, which the site reads.

Claude runs on Charles's Claude subscription (`CLAUDE_CODE_OAUTH_TOKEN`, from `claude
setup-token`) and Gemini on a Google AI Studio key (`GEMINI_API_KEY`). Nothing goes through
Vercel AI Gateway, so no run needs Gateway credits.

## Layout

A Turborepo + pnpm monorepo, laid out like Cal.com's.

```
agent/                the writer (the root package's), run in a Vercel Sandbox per episode
  run.ts                      one episode end to end: pick, write (Agent SDK), voice, mix, publish
  instructions.md             the job and the full style guide: edit the show's behavior here
  tools.ts                    the writer's tools, an in-process MCP server (thin wrappers)
  lib/script-input.ts         the schema check_script and submit_script take
vercel.ts             the Vercel project: the site as its one service, and the daily Cron Job
apps/
  web/                @upvoted/web: the Next.js App Router app
    app/page.tsx              the site: the latest episode, then the earlier ones in the index
    app/api/episode/          POST /api/episode, the manual trigger
    app/api/cron/daily-episode/  the daily Cron Job at 09:00 UTC
packages/
  types/              @upvoted/types: the zod data contract (contract.ts)
  lib/                @upvoted/lib: config.ts, storage.ts and small shared helpers
  features/           @upvoted/features: one folder per feature, exported as a subpath
    stories/          selection and the read tools   (@upvoted/features/stories)
    script/           checking and finishing scripts (@upvoted/features/script)
    voice/            Gemini voices and the mix      (@upvoted/features/voice)
    episodes/         the index, run triggers, sandbox (@upvoted/features/episodes)
    produce/          voice, mix and publish a script (@upvoted/features/produce)
  testing/            @upvoted/testing: shared test setup, fetch stubs and fixtures/
  tsconfig/           @upvoted/tsconfig: base.json and nextjs.json
scripts/
  episode.ts          voices, mixes and publishes a saved script (`pnpm episode`)
```

- **`@upvoted/types`** (`packages/types/contract.ts`) holds every schema the steps pass around:
  `StoryRef`, `EpisodeStory`, `Line`, `Segment`, `Script`, `ScriptDraft`, `EpisodeAudio`,
  `EpisodeRecord` and `EpisodeIndex`. Each is a zod schema (`ScriptSchema`) with its inferred type
  (`Script`). All of them are plain JSON (dates are ISO strings), so they round-trip through
  `JSON.stringify` unchanged.
  A `Script` runs intro, three stories, sign-off: only the host speaks in the intro and the
  sign-off, and story `i` is the host and correspondent `i`. A `ScriptDraft` is what Claude
  writes: the segments' kinds and lines, without story ids, title or show notes.
- **`@upvoted/lib/config`** is the show's config (name, time zone, cast, TTS model, retention),
  validated with zod at import. The `cast` is one `host` and three `correspondents`;
  correspondent `i` covers story `i` (`correspondentFor(i)`). Change the cast, voices or the
  show-wide speaking style (`tts.style`) there. `tts.model` is a Gemini API model id. The writer's
  model is in `agent/run.ts`, and `agent/instructions.md` names the cast too: change both
  together.
- **`@upvoted/lib/storage`** is the only way steps read and write files. See Storage below.
- **`@upvoted/lib/http`** has `fetchWithRetry`, `fetchJson` (timeouts and retries) and
  `createLimiter` (a concurrency cap).
- **`@upvoted/lib/dates`** has `episodeDate(now)`, an episode's date in the show's time zone.
- **`@upvoted/features/episodes`** reads and writes `index.json`: `loadIndex`, `findEpisode`,
  `loadExcludeIds(now)` (story ids from episodes in the `retention.excludeDays` days before
  `now`'s episode date, not counting that date), `episodeRecord(script, stories, audio, at)` and
  `publishEpisode(record)`, which inserts newest first, replaces a record with the same date,
  keeps `retention.episodes` (7) and deletes the dropped episodes' files. `handleRunRequest` (the
  manual trigger) and `handleScheduledRequest` (the Cron Job) start runs through `startEpisode`,
  which skips a published date unless `force` is set, and `startInSandbox` (`sandbox.ts`), which
  starts each run in a Vercel Sandbox.
- **`@upvoted/features/produce`**: `produceEpisode(draft, storyIds)` saves, voices, mixes and
  publishes a checked draft, through `saveScript`, `voiceSavedSegment` and `publishSaved`.
- **`@upvoted/features/stories`**: `selectStories`, `selectionTime`, and the read tools'
  functions `getArticle`, `getComments`, `getReplies` and `lookupStories`. Usernames never leave
  it.
- **`@upvoted/features/script`**: `checkScript(draft, storyIds, selection)` returns the problems
  with a draft (empty when it's ready): the contract and cast rules, the stories picked, no URLs,
  markdown or digits in the text, no line over 80 words (long turns are where the voice rushes), and the word budgets in `WORD_BUDGET` (intro 70–110, each story
  550–700, sign-off 40–70, at least 1,900 in all, since Gemini reads at up to 180 words a
  minute). `buildScript` adds the story ids, title and
  show notes from HN. `agent/instructions.md` states the same budgets; change both together.

### Package rules

- Internal packages ship TypeScript source with no build step. Each `package.json` exports its
  files directly (`@upvoted/lib/<file>`, `@upvoted/features/<feature>`). `apps/web` compiles
  them through `transpilePackages` in `next.config.ts`; add any new internal package there. The
  writer runs them from source with tsx.
- The site imports `@upvoted/features/episodes` only. Keep that subpath free of ffmpeg,
  Readability, the AI SDK and the Agent SDK, so they stay out of the Next.js bundle.
- **`@upvoted/lib` never imports `@upvoted/types`.** `@upvoted/types` imports
  `@upvoted/lib/config` (a line's speaker must be in the configured cast), so the reverse
  import would be a cycle. Storage takes any zod schema, so it doesn't need the contract.
- Dependencies go in the package that uses them. Versions shared by several packages live in
  the `catalog:` in `pnpm-workspace.yaml`.
- Inside a package, import its own files by relative path, without an extension. Import other
  packages by name (`@upvoted/lib/storage`), never by relative path.

## Commands

Run everything from the repo root. Node 24 (as the sandbox runs) and pnpm (the version pinned in
`packageManager`; `corepack enable` picks it up).

| Command          | What it does                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `pnpm install`   | Install all workspaces.                                                                     |
| `pnpm dev`       | Run the Next.js app locally (turbo `dev`).                                                  |
| `pnpm build`     | Build the app (turbo `build`, which runs `next build` in `apps/web`).                       |
| `pnpm lint`      | Biome lint and format check, per package plus the root files.                               |
| `pnpm format`    | Apply Biome's fixes: formatting, import order and safe lint fixes.                          |
| `pnpm typecheck` | `tsc --noEmit` per package plus the root (`scripts/`).                                      |
| `pnpm test`      | Vitest, per package through turbo.                                                          |
| `pnpm vitest`    | All packages' tests in one Vitest process (the root `test.projects` config), in watch mode. |
| `pnpm produce`   | Make an episode end to end, as a sandbox run does. See below.                               |
| `pnpm episode`   | Voice, mix and publish a saved script. See below.                                           |

Run one package's task with a filter, such as `pnpm turbo run test --filter=@upvoted/features`.
CI (`.github/workflows/ci.yml`) runs `lint`, `typecheck`, `test` and `build` on every pull
request and on pushes to `main`. Turbo runs in loose env mode, so tasks see the whole
environment. Add any variable that changes a task's output to its `env` in `turbo.json`.

### Making an episode locally

```
pnpm produce [--date YYYY-MM-DD] [--force]
```

runs `agent/run.ts`, exactly what a sandbox runs: it picks the stories, runs Claude Code on them
until it submits a checked script, then voices, mixes and publishes. Claude Code authenticates
with `CLAUDE_CODE_OAUTH_TOKEN` when it's set (any API key is then ignored), or else your own
Claude Code login on the machine. Voicing needs `GEMINI_API_KEY`, or `UPVOTED_FAKE_VOICES=1` for
tones. `vercel link && vercel env pull` writes `.env.local` with the project's variables and
`VERCEL_ENV=development`, so local runs keep to `preview/` in storage. Behind an HTTP proxy, set
`NODE_USE_ENV_PROXY=1` so Node's `fetch` uses it.

### `pnpm episode`

```
pnpm episode [--date YYYY-MM-DD] [--from STAGE] [--until STAGE]
```

`scripts/episode.ts` redoes the audio of a script a run saved: it voices, mixes and
publishes `episodes/<date>/script.json` through `@upvoted/lib/storage`, in the stages `voice`,
`mix` and `publish`.

- `--date` is the episode date (default: today in America/New_York).
- `--from mix` reuses the saved segment WAVs; `--until` stops after a stage.
- With `UPVOTED_FAKE_VOICES=1` the voice stage uses tones instead of Gemini, so
  `pnpm episode --until mix` makes a sample mix with no API key. The mix deletes the segment WAVs
  once the MP3 is saved, so rerun from `voice` rather than `mix`.

The runner loads `.env.local` and `.env` from the root, then `apps/web/.env.local`. It never
overrides a variable that's already set. Its first line says which store it uses: Blob when
`BLOB_READ_WRITE_TOKEN` is set, under `preview/` unless `VERCEL_ENV` is unset or `production`.

The runner uses tsx as a loader (`node --import tsx`) rather than the `tsx` CLI. The CLI opens an
IPC socket, which sandboxes often refuse.

## Conventions

- **Tools are thin.** Each tool in `agent/tools.ts` wraps a plain async function in
  `packages/features/<feature>/`, which never imports the Agent SDK or Next.js and is where the
  tests are. A step takes and returns small JSON (storage keys, ids, contract types), never audio
  bytes. Steps run in the sandbox, so only the site's routes are bound by Vercel Hobby's
  300-second function limit.
- **The show's behavior lives in `agent/instructions.md`.** Code enforces what must hold
  (`checkScript`, links from HN), the instructions say how to write. Don't test the wording.
- **Steps read and write files only through `@upvoted/lib/storage`.**
- **Tests never touch the network.** They sit next to the code as `*.test.ts`. Shared fixtures
  live in `packages/testing/fixtures/` and are read with `@upvoted/testing/fixtures`. The shared
  setup (`@upvoted/testing/setup`) makes any unstubbed `fetch` fail. It also points storage at a
  fresh temp folder per test and clears the Blob token. Stub requests with `stubFetch`
  (`@upvoted/testing/fetch`), or the HN APIs with `stubHnApi` (`@upvoted/testing/hn`). A package
  with tests has a `vitest.config.ts` that calls `testProject(name)` from
  `@upvoted/testing/vitest`.
- **Local output goes to `out/`** at the repo root (gitignored), or to `UPVOTED_OUT_DIR` if set.
- TypeScript is strict, including `noUncheckedIndexedAccess`. Biome formats with 2 spaces,
  single quotes and 100-column lines.
- The config (`@upvoted/lib/config`) and the contract (`@upvoted/types`) are shared by every
  step. Change them deliberately, and update the tests and this file with them.

## Tests

A test earns its place only if both hold: a plausible bug in the code under test would make it
fail, and a correct refactor wouldn't.

- **Don't write tests that** assert prompt or copy wording (error messages, page text, the
  script writer's prompt), or the content of fixtures we wrote ourselves; assert the order or
  count of calls to internal functions or mocks, unless that order is the behavior (the mix
  getting segments in script order, a retry calling again); mirror the implementation line by
  line; or duplicate another test.
- **Do test behavior that can break**: story selection, ranking and exclusions; HTML stripping,
  article failures, comment paging and that no username reaches the agent; the contract's speaker
  and segment rules and `checkScript`; show notes built from HN; the storage backends and the
  `preview/` prefix; splitting segments under the TTS limits; a real ffmpeg mix (duration,
  format, loudness); publish retention, exclusion and idempotency; the triggers' auth and the
  `force` re-run; that no other credential reaches the sandbox; and Gemini's 429 retries.
- Keep the suite deterministic. Steps that run in parallel may start in any order, so check
  what they produce, not the order they were called in. Fake only `Date` for time.
- When you delete a test that was the only coverage of something that matters, replace it with
  one behavioral test.

## The daily run

`vercel.ts` schedules `GET /api/cron/daily-episode` at `0 9 * * *` (09:00 UTC; Hobby fires it some
time in that hour), with `Authorization: Bearer $CRON_SECRET`. It starts a run for today's date in
the show's time zone, unless `index.json` already has that date's episode: then it starts nothing
and spends nothing. Stories come from the 24 hours before 09:00 UTC on the episode date, or before
now if that's still ahead (`selectionTime`).

The manual trigger is `POST /api/episode`. It requires `Authorization: Bearer $CRON_SECRET` (401
otherwise), takes an optional `?date=YYYY-MM-DD` (default: today in the show's time zone) and
`?force=1`, and answers `{ date, force, status, runId }`, where `status` is `started` or
`already published` and `runId` is the sandbox's name. With `force` it makes the episode again
from freshly selected stories and replaces the published one.

**Where a run happens.** Claude Code researches and writes for ten minutes or more, longer than a
Hobby function may run (300 seconds), so both routes only start a Vercel Sandbox
(`startInSandbox`) and answer. The sandbox (the `node:24` image, 2 vCPUs) clones this repo at the
deployed commit (`VERCEL_GIT_COMMIT_SHA`), runs `corepack pnpm install --filter "upvoted..."` and
then `agent/run.ts`, and stops itself after 44 minutes (Hobby's limit is 45). It gets only
`CLAUDE_CODE_OAUTH_TOKEN`, `GEMINI_API_KEY`, `BLOB_READ_WRITE_TOKEN`, `VERCEL_ENV` and the site
URL. Its output is in the sandbox's logs in the Vercel dashboard (tagged `app: upvoted` and the
date). Hobby includes 5 hours of sandbox CPU and 420 GB-hours of memory a month; a run is mostly
waiting on Claude and Gemini.

In `agent/run.ts`, Claude Code (`claude-sonnet-5-5`, medium effort) gets the style guide as its
system prompt, the day's three stories in its first message, and only these tools: Claude Code's
`WebSearch` and `WebFetch`, and `get_article`, `get_comments`, `get_replies`, `check_script` and
`submit_script` from `agent/tools.ts`. No shell, no files, no settings or CLAUDE.md. Both check
tools accept only a script about exactly the picked stories. Once Claude has submitted a script,
`run.ts` checks it again and calls `produceEpisode`; nothing is published unless every step
succeeded, and a failure exits non-zero.

**Cost and limits.** Claude's usage counts against Charles's subscription limits, not per token,
and `maxTurns` (120) stops a runaway session. A run that hits a usage limit fails rather than
waiting. A line starting `upvoted usage:` logs the turns, minutes, tokens, the SDK's estimate at
API prices, and the tools used.

The site (`app/page.tsx`) renders on each request from `index.json`, so a published episode shows
at once. It plays the latest episode, and below it lists the earlier ones still in the index
(`retention.episodes`), newest first, each with its own player and show notes. Earlier players use
`preload="none"`, so a page view fetches no metadata for their MP3s: Blob transfer is the limit
we're closest to. Each `EpisodeRecord` carries its `stories` (title, url, domain, HN link) for the
show notes.

## Deploying

The Vercel project builds from the **repo root** (its Root Directory is empty), with Node.js 24.
`vercel.ts` makes the Next.js site its one service (`web`, rooted at `apps/web`) and adds the
daily Cron Job, which Vercel runs on production only. There is no `vercel.json`. The routes reach
Vercel Sandbox with the deployment's OIDC token, so the project needs no Vercel token.

Preview deployments get `VERCEL_ENV=preview`, which their sandboxes inherit, so they read and
write under `preview/` in Blob and can't touch the live episode. A run there publishes to
`preview/index.json`, which the preview's own site shows.

## Voice and mix

`@upvoted/features/voice` turns a `Script` into `episode.mp3`:

- **`voiceSegment(date, index, segment)`** voices one segment with `config.tts.model`, called
  directly with `GEMINI_API_KEY` (`@ai-sdk/google`, `generateSpeech`), with the voices of the cast members in it (`segmentSpeakers`),
  and `config.tts.style` as the `instructions`. The host-only intro and sign-off use Gemini's
  single-speaker mode (the lines as `text`, the host's `voice`). A story uses two-speaker mode:
  the host's and its correspondent's voices in `providerOptions.google.multiSpeakerVoiceConfig`,
  the lines as `turns`, and each line's `cue` as its `speechMetadata.style` (`styleForCue` in
  `speech.ts`). Segments longer than one call's budget (`split.ts`: about 2 minutes of audio
  and 4,000 input tokens, well inside Gemini's 8,192-token, ~10.9-minute limits) are split at
  whole turns and joined, about eight calls an episode. For the free tier (about 3 requests a
  minute and 10 a day), the Gemini adapter sends one request at a time, at least 21 seconds
  apart, and retries only a 429, at most twice; any other error fails the run. Longer calls made Gemini read faster, up to 190 words
  a minute. Each call and each segment logs its words, predicted and actual seconds, and pace. It warns when a call's audio is far from what its
  word count predicts, which is how Gemini's voice swaps and dropped lines tend to show up.
  Adapters implement `SpeechAdapter` (`gemini.ts`, and `fake.ts` for tests and dry runs).
- **`mixEpisode(date, segmentKeys)`** runs ffmpeg once: the theme, the intro, a sting before
  each story segment, the stories, the sign-off and the theme's tail, with short pauses. The
  music is synthesized in the filtergraph (`music.ts`), so there are no audio files to license.
  Segment kinds come from the saved `script.json` (or from position when it's missing). The
  episode is loudness-normalized to −16 LUFS and encoded as a 44.1 kHz mono 96 kbps MP3 with
  ID3 tags.

**ffmpeg.** The binary comes from `ffmpeg-static`, a dependency of `@upvoted/features` whose
install script downloads it (allowed in `allowBuilds` in `pnpm-workspace.yaml`), so the sandbox's
`pnpm install` fetches it. `FFMPEG_BIN` overrides the path.

## Storage

`@upvoted/lib/storage` exports `putJson(key, value)`, `getJson(key, schema)` (null when missing),
`putFile(key, bytes, contentType)`, `getFile(key)` (a `Buffer`, or null), `list(prefix)`,
`del(keys)`, `describeStorage()`, and `keys`, which builds the key layout:

```
index.json
episodes/<date>/script.json
episodes/<date>/transcript.md
episodes/<date>/segments/<n>.wav     n = the segment's 0-based index in the script
episodes/<date>/episode.mp3
```

The backend is chosen on each call. With `BLOB_READ_WRITE_TOKEN` set it uses the public Vercel
Blob store. When `VERCEL_ENV` is set to anything but `production` (on previews, and locally after
`vercel env pull`), every key is stored under `preview/`; keys passed in and returned never
include the prefix. Keys are used as-is (no random suffix), writes overwrite, and JSON and text files are
cached by the CDN for 60 seconds. Without the token it uses the local filesystem under `out/`.
`put*` returns `{ key, url, bytes }`. The url is the public Blob URL, or a `file://` URL locally.

## Environment

`.env.example` names the variables. None is needed to build or test.

- `CLAUDE_CODE_OAUTH_TOKEN`: Claude Code's credential, a one-year token from `claude setup-token`
  on Charles's Claude subscription. Needed to make episodes; locally, your own Claude Code login
  works instead.
- `GEMINI_API_KEY`: a Google AI Studio API key, for Gemini TTS.
- `BLOB_READ_WRITE_TOKEN`: the Vercel Blob store. When unset, storage uses `out/`.
- `CRON_SECRET`: guards both routes that start runs; Vercel Cron sends it.
- `VERCEL_ENV`: set by Vercel. Anything but `production` keeps storage under `preview/`.
- `UPVOTED_FAKE_VOICES`: set to `1` for tones instead of Gemini in the voice stage.
- `FFMPEG_BIN`: optional. An ffmpeg binary to use instead of `ffmpeg-static`'s.
- `NEXT_PUBLIC_SITE_URL`: optional. The site's origin, which otherwise comes from Vercel's
  `VERCEL_PROJECT_PRODUCTION_URL`, or `http://localhost:3000` locally.

The Vercel project's Root Directory is the repo root (empty), not `apps/web`.
