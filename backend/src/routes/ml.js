import { runMlAnalytics } from '../services/mlService.js'

export function registerMlRoutes(router, db) {
  router.get('/api/ml/analytics', async (_req, ctx) => {
    const allowDemo = ctx.query.get('allow_demo_models') === 'true'
    return { status: 200, body: await runMlAnalytics(db, allowDemo) }
  })
}
