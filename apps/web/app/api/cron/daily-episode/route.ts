import { handleScheduledRequest, startInSandbox } from '@upvoted/features/episodes';

export const dynamic = 'force-dynamic';
// Starting a sandbox takes seconds; the episode itself runs in the sandbox, not here.
export const maxDuration = 60;

/**
 * The daily Cron Job (`crons` in vercel.ts): today's episode in the show's time zone, unless it's
 * already published. Vercel Cron sends `Authorization: Bearer $CRON_SECRET`.
 */
export function GET(request: Request): Promise<Response> {
  return handleScheduledRequest(request, startInSandbox);
}
