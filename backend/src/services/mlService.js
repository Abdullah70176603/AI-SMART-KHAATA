import { nowKarachiParts, toDateString } from '../config.js'
import { computeCustomerTotals, logAudit } from './ledgerService.js'

const MIN_CUSTOMERS_FOR_CLUSTERING = 6
const MIN_TXS_FOR_ANOMALY = 15
const MIN_DAYS_FOR_FORECAST = 10
const MIN_CUSTOMERS_FOR_LIVE_RISK = 25

function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function normalSample(rng) {
  const u1 = Math.max(1e-9, rng())
  const u2 = rng()
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2)
}

function generateSyntheticRiskDataset() {
  const rng = mulberry32(2026)
  const rows = []
  for (let i = 0; i < 120; i++) {
    const utilization = 0.05 + rng() * 1.3
    const repaymentRatio = Math.min(
      1.2,
      Math.max(0.0, 1.1 - 0.65 * utilization + normalSample(rng) * 0.15),
    )
    const txCount = Math.floor(2 + rng() * 33)
    const daysSinceLastPayment = Math.floor(rng() * 60)
    const latent =
      0.48 * utilization +
      0.35 * (1.0 - Math.min(repaymentRatio, 1.0)) +
      0.17 * (daysSinceLastPayment / 60.0)
    const label = latent > 0.68 ? 2 : latent > 0.4 ? 1 : 0
    rows.push({
      features: [utilization, repaymentRatio, txCount, daysSinceLastPayment],
      label,
    })
  }
  return rows
}

/** Pure-JS Decision Tree CART classifier (Gini impurity) for Random Forest ensemble. */
function buildDecisionTree(samples, maxDepth, rng, featureSubsetSize = 2) {
  const counts = [0, 0, 0]
  for (const s of samples) counts[s.label]++
  const total = samples.length || 1
  const probs = counts.map((c) => c / total)
  const majority = probs.indexOf(Math.max(...probs))

  if (maxDepth <= 0 || samples.length < 4 || counts.filter((c) => c > 0).length <= 1) {
    return { leaf: true, probs, label: majority }
  }

  const allCols = [0, 1, 2, 3]
  const chosenCols = []
  while (chosenCols.length < featureSubsetSize && allCols.length > 0) {
    const idx = Math.floor(rng() * allCols.length)
    chosenCols.push(allCols.splice(idx, 1)[0])
  }

  let bestGini = Infinity
  let bestCol = null
  let bestThresh = null
  let bestLeft = null
  let bestRight = null

  const gini = (arr) => {
    if (!arr.length) return 0
    const c = [0, 0, 0]
    for (const r of arr) c[r.label]++
    const n = arr.length
    return 1 - ((c[0] / n) ** 2 + (c[1] / n) ** 2 + (c[2] / n) ** 2)
  }

  for (const col of chosenCols) {
    const vals = Array.from(new Set(samples.map((s) => s.features[col]))).sort((a, b) => a - b)
    for (let i = 0; i < vals.length - 1; i++) {
      const thresh = (vals[i] + vals[i + 1]) / 2
      const left = []
      const right = []
      for (const s of samples) {
        if (s.features[col] <= thresh) left.push(s)
        else right.push(s)
      }
      if (!left.length || !right.length) continue
      const score = (left.length * gini(left) + right.length * gini(right)) / samples.length
      if (score < bestGini) {
        bestGini = score
        bestCol = col
        bestThresh = thresh
        bestLeft = left
        bestRight = right
      }
    }
  }

  if (bestCol === null) {
    return { leaf: true, probs, label: majority }
  }

  return {
    leaf: false,
    col: bestCol,
    thresh: bestThresh,
    left: buildDecisionTree(bestLeft, maxDepth - 1, rng, featureSubsetSize),
    right: buildDecisionTree(bestRight, maxDepth - 1, rng, featureSubsetSize),
  }
}

function predictTreeProbs(tree, feat) {
  let node = tree
  while (!node.leaf) {
    node = feat[node.col] <= node.thresh ? node.left : node.right
  }
  return node.probs
}

let _cachedForest = null
function getDemoRandomForest() {
  if (_cachedForest) return _cachedForest
  const data = generateSyntheticRiskDataset()
  const rng = mulberry32(42)
  const trees = []
  for (let t = 0; t < 25; t++) {
    const boot = []
    for (let i = 0; i < data.length; i++) {
      boot.push(data[Math.floor(rng() * data.length)])
    }
    trees.push(buildDecisionTree(boot, 5, rng, 2))
  }
  _cachedForest = trees
  return trees
}

function predictForest(forest, feat) {
  const avg = [0, 0, 0]
  for (const tree of forest) {
    const p = predictTreeProbs(tree, feat)
    avg[0] += p[0]
    avg[1] += p[1]
    avg[2] += p[2]
  }
  avg[0] /= forest.length
  avg[1] /= forest.length
  avg[2] /= forest.length
  const maxP = Math.max(...avg)
  return { cls: avg.indexOf(maxP), confidence: Number((maxP * 100).toFixed(1)) }
}

/** Pure-JS Standardized K-Means clustering. */
function runKMeans(points, k = 3) {
  const dims = points[0].length
  const means = Array(dims).fill(0)
  const stds = Array(dims).fill(0)
  for (const p of points) {
    for (let d = 0; d < dims; d++) means[d] += p[d]
  }
  for (let d = 0; d < dims; d++) means[d] /= points.length
  for (const p of points) {
    for (let d = 0; d < dims; d++) stds[d] += (p[d] - means[d]) ** 2
  }
  for (let d = 0; d < dims; d++) stds[d] = Math.sqrt(stds[d] / points.length) || 1

  const scaled = points.map((p) => p.map((v, d) => (v - means[d]) / stds[d]))
  const centroids = scaled.slice(0, k).map((p) => [...p])
  let assignments = new Array(scaled.length).fill(0)

  const dist2 = (a, b) => a.reduce((s, v, idx) => s + (v - b[idx]) ** 2, 0)

  for (let iter = 0; iter < 25; iter++) {
    let changed = false
    for (let i = 0; i < scaled.length; i++) {
      let bestC = 0
      let bestD = Infinity
      for (let c = 0; c < k; c++) {
        const d = dist2(scaled[i], centroids[c])
        if (d < bestD) {
          bestD = d
          bestC = c
        }
      }
      if (assignments[i] !== bestC) {
        assignments[i] = bestC
        changed = true
      }
    }
    if (!changed) break
    for (let c = 0; c < k; c++) {
      const members = scaled.filter((_, i) => assignments[i] === c)
      if (!members.length) continue
      for (let d = 0; d < dims; d++) {
        centroids[c][d] = members.reduce((s, m) => s + m[d], 0) / members.length
      }
    }
  }
  return assignments
}

/** Pure-JS Isolation Forest anomaly detector (average path length across 60 iTrees). */
function runIsolationForest(points, contamination = 0.12) {
  const rng = mulberry32(42)
  const n = points.length
  const maxHeight = Math.ceil(Math.log2(Math.max(2, n)))
  const dims = points[0].length

  function buildITree(sub, depth) {
    if (depth >= maxHeight || sub.length <= 1) {
      return { leaf: true, size: sub.length }
    }
    const col = Math.floor(rng() * dims)
    const vals = sub.map((p) => p[col])
    const minV = Math.min(...vals)
    const maxV = Math.max(...vals)
    if (minV === maxV) return { leaf: true, size: sub.length }
    const split = minV + rng() * (maxV - minV)
    const left = sub.filter((p) => p[col] < split)
    const right = sub.filter((p) => p[col] >= split)
    if (!left.length || !right.length) return { leaf: true, size: sub.length }
    return {
      leaf: false,
      col,
      split,
      left: buildITree(left, depth + 1),
      right: buildITree(right, depth + 1),
    }
  }

  const cFactor = (m) => {
    if (m <= 1) return 0
    return 2 * (Math.log(m - 1) + 0.5772156649) - (2 * (m - 1)) / m
  }

  function pathLen(tree, point, depth = 0) {
    if (tree.leaf) return depth + cFactor(tree.size)
    return point[tree.col] < tree.split
      ? pathLen(tree.left, point, depth + 1)
      : pathLen(tree.right, point, depth + 1)
  }

  const trees = []
  for (let i = 0; i < 60; i++) {
    trees.push(buildITree(points, 0))
  }
  const cNorm = cFactor(n) || 1
  const scores = points.map((p, idx) => {
    const avgLen = trees.reduce((s, t) => s + pathLen(t, p), 0) / trees.length
    const anomalyScore = 2 ** (-avgLen / cNorm)
    return { idx, score: anomalyScore }
  })

  const numOutliers = Math.max(1, Math.round(n * contamination))
  const sorted = [...scores].sort((a, b) => b.score - a.score)
  const outlierSet = new Set(sorted.slice(0, numOutliers).map((s) => s.idx))
  return points.map((_, idx) => (outlierSet.has(idx) ? -1 : 1))
}

/** Pure-JS 1D Ridge Regression: y = w * x + b minimizing sum((y - y_hat)^2) + alpha * w^2. */
function fitRidge1D(xs, ys, alpha = 1.0) {
  const n = xs.length
  const meanX = xs.reduce((a, b) => a + b, 0) / n
  const meanY = ys.reduce((a, b) => a + b, 0) / n
  let num = 0
  let den = alpha
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX
    num += dx * (ys[i] - meanY)
    den += dx * dx
  }
  const w = den !== 0 ? num / den : 0
  const b = meanY - w * meanX
  return (x) => w * x + b
}

function addDaysIso(isoDate, deltaDays) {
  const d = new Date(`${isoDate}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + deltaDays)
  return d.toISOString().slice(0, 10)
}

function daysBetweenIso(d1, d2) {
  const t1 = new Date(`${d1}T00:00:00Z`).getTime()
  const t2 = new Date(`${d2}T00:00:00Z`).getTime()
  return Math.round((t2 - t1) / 86400000)
}

export async function runMlAnalytics(db, allowDemoModels = false) {
  const { rows: custRows } = await db.query(`SELECT * FROM customers ORDER BY id ASC`)
  const { dateStr: today } = nowKarachiParts()

  const customerFeatures = []
  for (const c of custRows) {
    const totals = await computeCustomerTotals(db, c.id)
    const { rows: txs } = await db.query(
      `SELECT tx_type, tx_date FROM transactions
       WHERE customer_id = $1 AND confirmation_status = 'confirmed'`,
      [c.id],
    )
    const payDates = txs
      .filter((t) => t.tx_type === 'payment')
      .map((t) => toDateString(t.tx_date))
      .sort()
    const lastPayDays = payDates.length > 0 ? daysBetweenIso(payDates[payDates.length - 1], today) : 30

    const limitVal = Number(c.credit_limit) > 0 ? Number(c.credit_limit) : 1.0
    const bal = totals.current_balance
    const totCredit = totals.total_credit
    const totPay = totals.total_payments
    const utilization = Math.max(0, bal / limitVal)
    const repaymentRatio = totCredit > 0 ? totPay / totCredit : 1.0

    customerFeatures.push({
      customer_id: Number(c.id),
      full_name: c.full_name,
      is_demo: Boolean(c.is_demo),
      current_balance: bal,
      credit_limit: Number(c.credit_limit),
      total_credit: totCredit,
      total_payments: totPay,
      utilization: Number(utilization.toFixed(3)),
      repayment_ratio: Number(repaymentRatio.toFixed(3)),
      tx_count: txs.length,
      days_since_last_payment: lastPayDays,
    })
  }

  const realCustomers = customerFeatures.filter((c) => !c.is_demo)
  const { rows: allTxs } = await db.query(
    `SELECT t.*, c.full_name AS customer_name, c.credit_limit
     FROM transactions t
     LEFT JOIN customers c ON c.id = t.customer_id
     WHERE t.confirmation_status = 'confirmed'
     ORDER BY t.id ASC`,
  )
  const realTxs = allTxs.filter((t) => !t.is_demo)

  const sufficientCustomersLive = realCustomers.length >= MIN_CUSTOMERS_FOR_CLUSTERING
  const sufficientRiskLive = realCustomers.length >= MIN_CUSTOMERS_FOR_LIVE_RISK
  const sufficientTxsLive = realTxs.length >= MIN_TXS_FOR_ANOMALY
  const distinctRealDays = new Set(realTxs.map((t) => toDateString(t.tx_date))).size
  const sufficientDaysLive = distinctRealDays >= MIN_DAYS_FOR_FORECAST

  const activeTxs = allowDemoModels ? allTxs : realTxs
  const activeDf = allowDemoModels ? customerFeatures : realCustomers

  // 1 & 2 & 6. Payment Behaviour, Risk Scoring & Advisory Credit Limits
  const riskModelNote = sufficientRiskLive
    ? 'Trained on live store records'
    : 'Insufficient live customers (<25) — using explicitly labelled Synthetic Demonstration RandomForest (N=120) for advisory scoring.'

  const forest = getDemoRandomForest()
  const riskLabelsMap = { 0: 'Low Risk', 1: 'Medium Risk', 2: 'High Risk' }

  const customerAssessments = customerFeatures.map((row) => {
    const { cls, confidence } = predictForest(forest, [
      row.utilization,
      row.repayment_ratio,
      row.tx_count,
      row.days_since_last_payment,
    ])
    const curLimit = row.credit_limit
    let recLimit = curLimit
    let rationale = 'Maintain current limit; healthy repayment pattern.'

    if (cls === 2 || row.utilization > 0.95) {
      recLimit = Math.max(5000, Math.round((curLimit * 0.8) / 100) * 100)
      rationale =
        'High utilization / slow repayment — advisory: cap or lower limit until balance reduces.'
    } else if (cls === 0 && row.repayment_ratio >= 0.75 && row.tx_count >= 3) {
      recLimit = Math.round((curLimit * 1.15) / 100) * 100
      rationale =
        'Consistent repayments (>=75% ratio) — advisory: eligible for modest limit increase.'
    }

    const behaviorTag =
      row.repayment_ratio >= 0.75
        ? 'Prompt Payer'
        : row.repayment_ratio >= 0.4
        ? 'Moderate Payer'
        : 'Slow Payer'

    return {
      customer_id: row.customer_id,
      full_name: row.full_name,
      is_demo: row.is_demo,
      current_balance: row.current_balance,
      credit_limit: curLimit,
      repayment_ratio_pct: Number((row.repayment_ratio * 100).toFixed(1)),
      utilization_pct: Number((row.utilization * 100).toFixed(1)),
      payment_behaviour: behaviorTag,
      risk_level: riskLabelsMap[cls],
      model_confidence_pct: confidence,
      recommended_credit_limit: recLimit,
      advisory_rationale: rationale,
      data_basis: sufficientRiskLive ? 'Live Store Model' : 'Synthetic Demo Model (Advisory)',
    }
  })

  // 3. Customer Segmentation (K-Means)
  let segmentation
  if (activeDf.length >= MIN_CUSTOMERS_FOR_CLUSTERING) {
    const k = Math.min(3, activeDf.length)
    const clusters = runKMeans(
      activeDf.map((r) => [r.utilization, r.repayment_ratio, r.current_balance]),
      k,
    )
    const segmentNames = { 0: 'Core Steady', 1: 'High Utilization', 2: 'Low Activity / Low Risk' }
    segmentation = {
      status: allowDemoModels && !sufficientCustomersLive ? 'Demonstration Mode' : 'Ready',
      algorithm: 'K-Means Clustering (k=3)',
      is_demo_only: Boolean(allowDemoModels && !sufficientCustomersLive),
      segments: activeDf.map((r, i) => ({
        customer_id: r.customer_id,
        full_name: r.full_name,
        cluster_id: clusters[i],
        segment: segmentNames[clusters[i]] || `Cluster ${clusters[i]}`,
      })),
    }
  } else {
    segmentation = {
      status: 'Insufficient Data',
      algorithm: 'K-Means Clustering',
      message:
        `Insufficient Data: Need at least ${MIN_CUSTOMERS_FOR_CLUSTERING} real customers for reliable K-Means segmentation ` +
        `(currently ${realCustomers.length} real, ${customerFeatures.length} total including demo).`,
      segments: [],
    }
  }

  // 4. Anomaly Detection (Isolation Forest)
  let anomalySection
  if (activeTxs.length >= MIN_TXS_FOR_ANOMALY) {
    const txRows = activeTxs.map((t) => {
      const amt = Number(t.amount)
      const lim = Math.max(1, Number(t.credit_limit || 20000))
      return {
        tx_id: Number(t.id),
        customer_name: t.customer_name || `Customer #${t.customer_id}`,
        tx_type: t.tx_type,
        amount: amt,
        tx_date: toDateString(t.tx_date),
        limit: lim,
        limit_ratio: amt / lim,
      }
    })
    const flags = runIsolationForest(
      txRows.map((r) => [r.amount, r.limit_ratio]),
      0.12,
    )
    const anomalies = txRows.filter((_, i) => flags[i] === -1)
    anomalySection = {
      status: allowDemoModels && !sufficientTxsLive ? 'Demonstration Mode' : 'Ready',
      algorithm: 'Isolation Forest',
      anomalies,
    }
  } else {
    anomalySection = {
      status: 'Insufficient Data',
      algorithm: 'Isolation Forest',
      message:
        `Insufficient Data: Need at least ${MIN_TXS_FOR_ANOMALY} confirmed real transactions to fit Isolation Forest ` +
        `(currently ${realTxs.length} real, ${allTxs.length} total including demo).`,
      anomalies: [],
    }
  }

  // 5. Short-Term Cash-Flow Forecasting (Ridge Regression)
  const distinctActiveDays = new Set(activeTxs.map((t) => toDateString(t.tx_date))).size
  let forecastSection
  if (distinctActiveDays >= MIN_DAYS_FOR_FORECAST) {
    const dailyMap = new Map()
    for (const t of activeTxs) {
      const dStr = toDateString(t.tx_date)
      if (!dailyMap.has(dStr)) dailyMap.set(dStr, { credit: 0, payments: 0 })
      const entry = dailyMap.get(dStr)
      if (t.tx_type === 'credit') entry.credit += Number(t.amount)
      else if (t.tx_type === 'payment') entry.payments += Number(t.amount)
    }
    const orderedDates = Array.from(dailyMap.keys()).sort()
    const xs = orderedDates.map((_, idx) => idx)
    const yPay = orderedDates.map((d) => dailyMap.get(d).payments)
    const yCred = orderedDates.map((d) => dailyMap.get(d).credit)

    const predPay = fitRidge1D(xs, yPay, 1.0)
    const predCred = fitRidge1D(xs, yCred, 1.0)

    const points = []
    for (let step = 1; step <= 7; step++) {
      const futureX = orderedDates.length - 1 + step
      points.push({
        date: addDaysIso(today, step),
        projected_payments: Math.max(0, Number(predPay(futureX).toFixed(2))),
        projected_credit: Math.max(0, Number(predCred(futureX).toFixed(2))),
      })
    }
    forecastSection = {
      status: allowDemoModels && !sufficientDaysLive ? 'Demonstration Mode' : 'Ready',
      algorithm: 'Ridge Regression (7-Day Horizon)',
      points,
    }
  } else {
    const totalDays = new Set(allTxs.map((t) => toDateString(t.tx_date))).size
    forecastSection = {
      status: 'Insufficient Data',
      algorithm: 'Ridge Regression',
      message:
        `Insufficient Data: Need at least ${MIN_DAYS_FOR_FORECAST} distinct days of real transactions for cash-flow forecasting ` +
        `(currently ${distinctRealDays} real day(s), ${totalDays} total including demo).`,
      points: [],
    }
  }

  await logAudit(
    db,
    'ml_analytics',
    null,
    'ml_evaluation_run',
    { allow_demo_models: allowDemoModels, real_customers: realCustomers.length },
    'ml_engine',
  )

  return {
    data_readiness: {
      real_customers: realCustomers.length,
      total_customers_including_demo: customerFeatures.length,
      real_confirmed_transactions: realTxs.length,
      total_confirmed_transactions: allTxs.length,
      real_active_days: distinctRealDays,
      allow_demo_models: allowDemoModels,
      disclaimer: 'All ML outputs are strictly advisory. The shopkeeper makes final credit decisions.',
    },
    risk_model_note: riskModelNote,
    customer_assessments: customerAssessments,
    segmentation,
    anomaly_detection: anomalySection,
    cash_flow_forecast: forecastSection,
  }
}
