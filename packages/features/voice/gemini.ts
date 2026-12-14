import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { config } from '@upvoted/lib/config';
import { APICallError, generateSpeech, type SpeechModel } from 'ai';
import type { DialogueRequest, SpeechAdapter } from './speech';

/**
 * Gemini's free tier allows about 3 TTS requests a minute and 10 a day per project, so calls go
 * one at a time, at least this far apart (retries included).
 */
const MIN_CALL_INTERVAL_MS = 21_000;
/** Retries after a 429 (rate limited), on top of the first attempt. Other errors fail at once. */
const MAX_RATE_LIMIT_RETRIES = 2;

/**
 * The `generateSpeech` options for a Gemini call, with the show-wide style as `instructions`.
 *
 * One speaker (the host alone) uses single-speaker mode: the lines as plain `text` in that
 * speaker's prebuilt `voice`. Two speakers (the host and a correspondent) use two-speaker mode:
 * both voices in `multiSpeakerVoiceConfig` and the lines as `turns`, where a turn's own `style`
 * overrides the instructions. `text` is then empty because `turns` carries the transcript.
 */
export function geminiSpeechOptions(request: DialogueRequest) {
  const [only, ...others] = request.speakers;
  if (only && others.length === 0) {
    return {
      text: request.turns.map((turn) => turn.text).join('\n\n'),
      voice: only.voice,
      outputFormat: 'wav',
      instructions: request.instructions,
    };
  }
  if (request.speakers.length !== 2) {
    throw new Error(`Gemini voices one or two speakers, not ${request.speakers.length}`);
  }
  return {
    text: '',
    outputFormat: 'wav',
    instructions: request.instructions,
    providerOptions: {
      google: {
        multiSpeakerVoiceConfig: {
          speakerVoiceConfigs: request.speakers.map((speaker) => ({
            speaker: speaker.name,
            voiceConfig: { prebuiltVoiceConfig: { voiceName: speaker.voice } },
          })),
        },
        turns: request.turns.map((turn) => ({
          text: turn.text,
          speechMetadata: turn.style
            ? { speaker: turn.speaker, style: turn.style }
            : { speaker: turn.speaker },
        })),
      },
    },
  };
}

/**
 * Gemini TTS, called directly with a Google AI Studio key (`GEMINI_API_KEY`). Calls from every
 * segment share one queue: one request at a time, `MIN_CALL_INTERVAL_MS` apart, and only a 429
 * is retried, so an episode stays inside the free tier's per-minute and per-day limits.
 */
export function geminiAdapter(
  model: SpeechModel = defaultModel(),
  { minIntervalMs = MIN_CALL_INTERVAL_MS } = {},
): SpeechAdapter {
  return {
    name: typeof model === 'string' ? model : model.modelId,
    async synthesize(request, { timeoutMs }) {
      const options = geminiSpeechOptions(request);
      for (let attempt = 0; ; attempt++) {
        try {
          const result = await paced(minIntervalMs, () =>
            generateSpeech({
              model,
              ...options,
              maxRetries: 0,
              abortSignal: AbortSignal.timeout(timeoutMs),
            }),
          );
          for (const warning of result.warnings) {
            console.warn(`  TTS warning: ${JSON.stringify(warning)}`);
          }
          return result.audio.uint8Array;
        } catch (error) {
          if (!isRateLimited(error) || attempt >= MAX_RATE_LIMIT_RETRIES) throw error;
          console.warn(`  TTS rate limited (429), retry ${attempt + 1}/${MAX_RATE_LIMIT_RETRIES}`);
        }
      }
    },
  };
}

function defaultModel(): SpeechModel {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set: get a key at aistudio.google.com');
  return createGoogleGenerativeAI({ apiKey }).speech(config.tts.model);
}

function isRateLimited(error: unknown): boolean {
  return APICallError.isInstance(error) && error.statusCode === 429;
}

/** The request queue and when its last request started, shared by every adapter in the process. */
let queue: Promise<unknown> = Promise.resolve();
let lastStart = Number.NEGATIVE_INFINITY;

/** Runs `task` once every earlier one has finished and `intervalMs` has passed since it started. */
function paced<T>(intervalMs: number, task: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastStart + intervalMs - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastStart = Date.now();
    return task();
  });
  queue = run.catch(() => {});
  return run;
}
