import { handleRunRequest, startInSandbox } from '@upvoted/features/episodes';

export const dynamic = 'force-dynamic';
// Starting a sandbox takes seconds; the episode itself runs in the sandbox, not here.
export const maxDuration = 60;

/**
 * The manual trigger: `POST /api/episode` with `Authorization: Bearer $CRON_SECRET`, an optional
 * `?date=YYYY-MM-DD` and `?force=1`. Starts the run in a Vercel Sandbox and answers at once.
 */
export function POST(request: Request): Promise<Response> {
  return handleRunRequest(request, startInSandbox);
}
