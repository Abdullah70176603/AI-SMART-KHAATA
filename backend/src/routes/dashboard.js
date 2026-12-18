import { getSettings, toIsoLocal } from '../config.js'
import { getDashboardMetrics } from '../services/ledgerService.js'

export function registerDashboardRoutes(router, db) {
  router.get('/api/dashboard/summary', async (_req, _ctx) => {
    const metrics = await getDashboardMetrics(db)
    const [totalRes, subRes, delRes, failRes, lastRes, setRes] = await Promise.all([
      db.query(`SELECT COUNT(*) AS cnt FROM message_logs`),
      db.query(`SELECT COUNT(*) AS cnt FROM message_logs WHERE status = 'submitted'`),
      db.query(`SELECT COUNT(*) AS cnt FROM message_logs WHERE status IN ('delivered', 'read')`),
      db.query(`SELECT COUNT(*) AS cnt FROM message_logs WHERE status = 'failed'`),
      db.query(`SELECT created_at FROM message_logs ORDER BY created_at DESC LIMIT 1`),
      db.query(`SELECT pause_all_automated FROM notification_settings WHERE id = 1`),
    ])

    metrics.whatsapp_summary = {
      total_messages: Number(totalRes.rows[0].cnt),
      submitted_messages: Number(subRes.rows[0].cnt),
      delivered_messages: Number(delRes.rows[0].cnt),
      failed_messages: Number(failRes.rows[0].cnt),
      pause_all_automated: Boolean(setRes.rows[0]?.pause_all_automated ?? false),
      last_message_at: lastRes.rows[0] ? toIsoLocal(lastRes.rows[0].created_at) : null,
      ultramsg_configured: getSettings().ultramsg_configured,
    }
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
