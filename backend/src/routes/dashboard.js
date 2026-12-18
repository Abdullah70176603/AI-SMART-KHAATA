import { toIsoLocal } from '../config.js'
import { getDashboardMetrics } from '../services/ledgerService.js'

export function registerDashboardRoutes(router, db) {
  router.get('/api/dashboard/summary', async (_req, _ctx) => {
    const metrics = await getDashboardMetrics(db)
    return { status: 200, body: metrics }
  })

  router.get('/api/dashboard/audit-logs', async (_req, ctx) => {
    const limit = Math.max(1, Math.min(500, Number(ctx.query.get('limit') || 50)))
    const { rows } = await db.query(
      `SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT $1`,
      [limit],
    )
    return {
      status: 200,
      body: rows.map((l) => ({
        id: Number(l.id),
        entity_type: l.entity_type,
        entity_id: l.entity_id !== null ? Number(l.entity_id) : null,
        action: l.action,
        actor: l.actor,
        details_json: l.details_json,
        created_at: toIsoLocal(l.created_at),
      })),
    }
  })
}
