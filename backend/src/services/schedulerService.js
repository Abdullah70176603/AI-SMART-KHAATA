import { nowKarachiParts } from '../config.js'
import { getOrCreateSettings, sendBulkReminders } from './ultramsgService.js'

let _intervalId = null
let _lastMonthlyRun = ''
let _lastDailyRun = ''

async function tickScheduler(db) {
  try {
    const now = nowKarachiParts()
    const setting = await getOrCreateSettings(db)
    if (setting.pause_all_automated) return

    // 1st of every month at 10:00 AM Asia/Karachi
    if (
      setting.monthly_reminder_enabled &&
      now.dayOfMonth === Number(setting.monthly_reminder_day || 1) &&
      now.hourNum === 10 &&
      now.minuteNum === 0 &&
      _lastMonthlyRun !== now.yearMonth
    ) {
      _lastMonthlyRun = now.yearMonth
      await sendBulkReminders(db, 'monthly_reminder', true)
    }

    // Optional daily reminder at 10:30 AM Asia/Karachi
    if (
      setting.daily_reminder_enabled &&
      now.hourNum === 10 &&
      now.minuteNum === 30 &&
      _lastDailyRun !== now.dateStr
    ) {
      _lastDailyRun = now.dateStr
      await sendBulkReminders(db, 'daily_reminder', true)
    }
  } catch (err) {
    console.error('[Scheduler] Reminder tick error:', err?.message || err)
  }
}

export function startScheduler(db) {
  if (_intervalId) return
  _intervalId = setInterval(() => {
    void tickScheduler(db)
  }, 60 * 1000)
  _intervalId.unref?.()
}

export function stopScheduler() {
  if (_intervalId) {
    clearInterval(_intervalId)
    _intervalId = null
  }
}
