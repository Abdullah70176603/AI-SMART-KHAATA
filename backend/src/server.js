import { getSettings } from './config.js'
import { closePool, createDbAdapter, ensureSchema } from './db.js'
import { seedInitialData } from './services/ledgerService.js'
import { startScheduler, stopScheduler } from './services/schedulerService.js'
import { createAppServer } from './app.js'

async function main() {
  const settings = getSettings()
  const db = createDbAdapter()

  // Verify PostgreSQL connectivity & ensure missing tables only (never overwrites existing data)
  await db.query('SELECT 1')
  await ensureSchema(db)
  await seedInitialData(db)

  startScheduler(db)

  const server = createAppServer(db)
  const host = process.env.HOST || '0.0.0.0'
  const port = settings.PORT || 8000

  server.listen(port, host, () => {
    console.log(`[AL JANNAT STORE] Pure Node.js HTTP server listening on http://${host}:${port}`)
  })

  const shutdown = async () => {
    stopScheduler()
    server.close(async () => {
      await closePool()
      process.exit(0)
    })
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((err) => {
  const safeMsg = String(err?.message || err || 'Unknown error').replace(
    /postgres(?:ql)?(?:\+psycopg)?:\/\/\S+/gi,
    'postgresql://[REDACTED]',
  )
  console.error('[Startup Failed]', safeMsg)
  process.exit(1)
})
