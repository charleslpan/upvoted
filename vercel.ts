/**
 * The Vercel project, built from the repo root: the Next.js site in apps/web as its one service.
 * The site's routes also start episode runs (in a Vercel Sandbox each): the daily Cron Job below
 * at 09:00 UTC and the manual trigger, POST /api/episode.
 */
export default {
  services: {
    web: {
      framework: 'nextjs',
      root: 'apps/web',
      buildCommand: 'node node_modules/next/dist/bin/next build',
    },
  },
  routes: [{ src: '^(.*)$', destination: { type: 'service', service: 'web' } }],
  crons: [{ path: '/api/cron/daily-episode', schedule: '0 9 * * *' }],
};
