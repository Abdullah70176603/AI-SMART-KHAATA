from datetime import timedelta
from pathlib import Path
import joblib
import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.ensemble import IsolationForest, RandomForestClassifier
from sklearn.linear_model import Ridge
from sklearn.preprocessing import StandardScaler
from sqlalchemy.orm import Session

from ..models import Customer, Transaction, now_karachi
from .ledger import compute_customer_totals, log_audit

MODEL_CACHE_DIR = Path(__file__).resolve().parents[2] / "ml_artifacts"

MIN_CUSTOMERS_FOR_CLUSTERING = 6
MIN_TXS_FOR_ANOMALY = 15
MIN_DAYS_FOR_FORECAST = 10
MIN_CUSTOMERS_FOR_LIVE_RISK = 25


def _generate_synthetic_risk_dataset() -> pd.DataFrame:
    """
    Explicitly labelled synthetic Pakistani retail dataset (N=120) for demonstrating
    RandomForest credit-risk classification when live store history has < 25 customers.
    Never mixed into actual store SQLite tables.
    """
    rng = np.random.default_rng(2026)
    n = 120
    utilization = rng.uniform(0.05, 1.35, n)
    repayment_ratio = np.clip(1.1 - 0.65 * utilization + rng.normal(0, 0.15, n), 0.0, 1.2)
    tx_count = rng.integers(2, 35, n)
    days_since_last_payment = rng.integers(0, 60, n)

    # Label: 0 = Low Risk, 1 = Medium Risk, 2 = High Risk
    risk_score_latent = (
        0.48 * utilization
        + 0.35 * (1.0 - np.minimum(repayment_ratio, 1.0))
        + 0.17 * (days_since_last_payment / 60.0)
    )
    labels = np.where(risk_score_latent > 0.68, 2, np.where(risk_score_latent > 0.40, 1, 0))

    return pd.DataFrame(
        {
            "utilization": utilization,
            "repayment_ratio": repayment_ratio,
            "tx_count": tx_count,
            "days_since_last_payment": days_since_last_payment,
            "risk_label": labels,
        }
    )


def _get_or_train_demo_risk_model():
    MODEL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    model_path = MODEL_CACHE_DIR / "demo_risk_rf.joblib"
    if model_path.exists():
        return joblib.load(model_path)

    df = _generate_synthetic_risk_dataset()
    X = df[["utilization", "repayment_ratio", "tx_count", "days_since_last_payment"]]
    y = df["risk_label"]
    clf = RandomForestClassifier(n_estimators=80, random_state=42, max_depth=5)
    clf.fit(X, y)
    joblib.dump(clf, model_path)
    return clf


def _build_customer_feature_frame(db: Session) -> pd.DataFrame:
    customers = db.query(Customer).order_by(Customer.id.asc()).all()
    today = now_karachi().date()
    rows = []
    for c in customers:
        totals = compute_customer_totals(db, c.id)
        txs = (
            db.query(Transaction)
            .filter(Transaction.customer_id == c.id, Transaction.confirmation_status == "confirmed")
            .all()
        )
        pay_dates = [t.tx_date for t in txs if t.tx_type == "payment"]
        last_pay_days = (today - max(pay_dates)).days if pay_dates else 30

        limit_val = float(c.credit_limit) if float(c.credit_limit) > 0 else 1.0
        bal = float(totals["current_balance"])
        tot_credit = float(totals["total_credit"])
        tot_pay = float(totals["total_payments"])

        utilization = max(0.0, bal / limit_val)
        repayment_ratio = (tot_pay / tot_credit) if tot_credit > 0 else 1.0

        rows.append(
            {
                "customer_id": c.id,
                "full_name": c.full_name,
                "is_demo": c.is_demo,
                "current_balance": bal,
                "credit_limit": float(c.credit_limit),
                "total_credit": tot_credit,
                "total_payments": tot_pay,
                "utilization": round(utilization, 3),
                "repayment_ratio": round(repayment_ratio, 3),
                "tx_count": len(txs),
                "days_since_last_payment": int(last_pay_days),
            }
        )
    return pd.DataFrame(rows)


def run_ml_analytics(db: Session, allow_demo_models: bool = False) -> dict:
    df = _build_customer_feature_frame(db)
    real_customers = df[~df["is_demo"]] if not df.empty else df
    real_txs = (
        db.query(Transaction)
        .filter(Transaction.confirmation_status == "confirmed", Transaction.is_demo.is_(False))
        .all()
    )
    all_txs = (
        db.query(Transaction)
        .filter(Transaction.confirmation_status == "confirmed")
        .all()
    )

    sufficient_customers_live = len(real_customers) >= MIN_CUSTOMERS_FOR_CLUSTERING
    sufficient_risk_live = len(real_customers) >= MIN_CUSTOMERS_FOR_LIVE_RISK
    sufficient_txs_live = len(real_txs) >= MIN_TXS_FOR_ANOMALY
    distinct_real_days = len({t.tx_date for t in real_txs})
    sufficient_days_live = distinct_real_days >= MIN_DAYS_FOR_FORECAST

    active_txs = all_txs if allow_demo_models else real_txs
    active_df = df if allow_demo_models else real_customers

    # 1 & 2 & 6. Payment Behaviour, Risk Scoring & Advisory Credit Limit Recommendations
    risk_model_note = (
        "Trained on live store records"
        if sufficient_risk_live
        else "Insufficient live customers (<25) — using explicitly labelled Synthetic Demonstration RandomForest (N=120) for advisory scoring."
    )
    risk_clf = _get_or_train_demo_risk_model()
    risk_labels_map = {0: "Low Risk", 1: "Medium Risk", 2: "High Risk"}

    customer_assessments = []
    if not df.empty:
        feats = df[["utilization", "repayment_ratio", "tx_count", "days_since_last_payment"]]
        preds = risk_clf.predict(feats)
        probs = risk_clf.predict_proba(feats)

        for idx, row in df.iterrows():
            pred_cls = int(preds[idx])
            confidence = round(float(np.max(probs[idx])) * 100, 1)
            cur_limit = row["credit_limit"]
            rec_limit = cur_limit
            rationale = "Maintain current limit; healthy repayment pattern."

            if pred_cls == 2 or row["utilization"] > 0.95:
                rec_limit = max(5000.0, round(cur_limit * 0.80, -2))
                rationale = "High utilization / slow repayment — advisory: cap or lower limit until balance reduces."
            elif pred_cls == 0 and row["repayment_ratio"] >= 0.75 and row["tx_count"] >= 3:
                rec_limit = round(cur_limit * 1.15, -2)
                rationale = "Consistent repayments (>=75% ratio) — advisory: eligible for modest limit increase."

            behavior_tag = (
                "Prompt Payer"
                if row["repayment_ratio"] >= 0.75
                else "Moderate Payer"
                if row["repayment_ratio"] >= 0.40
                else "Slow Payer"
            )

            customer_assessments.append(
                {
                    "customer_id": int(row["customer_id"]),
                    "full_name": row["full_name"],
                    "is_demo": bool(row["is_demo"]),
                    "current_balance": row["current_balance"],
                    "credit_limit": cur_limit,
                    "repayment_ratio_pct": round(row["repayment_ratio"] * 100, 1),
                    "utilization_pct": round(row["utilization"] * 100, 1),
                    "payment_behaviour": behavior_tag,
                    "risk_level": risk_labels_map[pred_cls],
                    "model_confidence_pct": confidence,
                    "recommended_credit_limit": rec_limit,
                    "advisory_rationale": rationale,
                    "data_basis": "Synthetic Demo Model (Advisory)" if not sufficient_risk_live else "Live Store Model",
                }
            )

    # 3. Customer Segmentation (K-Means)
    if len(active_df) >= MIN_CUSTOMERS_FOR_CLUSTERING:
        seg_feats = active_df[["utilization", "repayment_ratio", "current_balance"]].values
        scaled = StandardScaler().fit_transform(seg_feats)
        k = min(3, len(active_df))
        km = KMeans(n_clusters=k, random_state=42, n_init=10)
        clusters = km.fit_predict(scaled)
        segment_names = {0: "Core Steady", 1: "High Utilization", 2: "Low Activity / Low Risk"}
        segmentation = {
            "status": "Demonstration Mode" if allow_demo_models and not sufficient_customers_live else "Ready",
            "algorithm": "K-Means Clustering (k=3)",
            "is_demo_only": bool(allow_demo_models and not sufficient_customers_live),
            "segments": [
                {
                    "customer_id": int(active_df.iloc[i]["customer_id"]),
                    "full_name": active_df.iloc[i]["full_name"],
                    "cluster_id": int(clusters[i]),
                    "segment": segment_names.get(int(clusters[i]), f"Cluster {clusters[i]}"),
                }
                for i in range(len(active_df))
            ],
        }
    else:
        segmentation = {
            "status": "Insufficient Data",
            "algorithm": "K-Means Clustering",
            "message": (
                f"Insufficient Data: Need at least {MIN_CUSTOMERS_FOR_CLUSTERING} real customers for reliable K-Means segmentation "
                f"(currently {len(real_customers)} real, {len(df)} total including demo)."
            ),
            "segments": [],
        }

    # 4. Anomaly Detection (Isolation Forest)
    if len(active_txs) >= MIN_TXS_FOR_ANOMALY:
        tx_rows = [
            {
                "tx_id": t.id,
                "customer_name": t.customer.full_name if t.customer else f"Customer #{t.customer_id}",
                "tx_type": t.tx_type,
                "amount": float(t.amount),
                "tx_date": t.tx_date.isoformat(),
                "limit": float(t.customer.credit_limit) if t.customer else 20000.0,
            }
            for t in active_txs
        ]
        tx_df = pd.DataFrame(tx_rows)
        tx_df["limit_ratio"] = tx_df["amount"] / tx_df["limit"].clip(lower=1.0)
        iso = IsolationForest(contamination=0.12, random_state=42)
        tx_df["anomaly_flag"] = iso.fit_predict(tx_df[["amount", "limit_ratio"]])
        anomalies = tx_df[tx_df["anomaly_flag"] == -1].to_dict(orient="records")
        anomaly_section = {
            "status": "Demonstration Mode" if allow_demo_models and not sufficient_txs_live else "Ready",
            "algorithm": "Isolation Forest",
            "anomalies": anomalies,
        }
    else:
        anomaly_section = {
            "status": "Insufficient Data",
            "algorithm": "Isolation Forest",
            "message": (
                f"Insufficient Data: Need at least {MIN_TXS_FOR_ANOMALY} confirmed real transactions to fit Isolation Forest "
                f"(currently {len(real_txs)} real, {len(all_txs)} total including demo)."
            ),
            "anomalies": [],
        }

    # 5. Short-Term Cash-Flow Forecasting (Ridge Regression)
    distinct_active_days = len({t.tx_date for t in active_txs})
    if distinct_active_days >= MIN_DAYS_FOR_FORECAST:
        daily_map = {}
        for t in active_txs:
            d_str = t.tx_date.isoformat()
            daily_map.setdefault(d_str, {"credit": 0.0, "payments": 0.0})
            if t.tx_type == "credit":
                daily_map[d_str]["credit"] += float(t.amount)
            elif t.tx_type == "payment":
                daily_map[d_str]["payments"] += float(t.amount)
        ordered_dates = sorted(daily_map.keys())
        X_days = np.arange(len(ordered_dates)).reshape(-1, 1)
        y_pay = np.array([daily_map[d]["payments"] for d in ordered_dates])
        y_cred = np.array([daily_map[d]["credit"] for d in ordered_dates])

        reg_pay = Ridge(alpha=1.0).fit(X_days, y_pay)
        reg_cred = Ridge(alpha=1.0).fit(X_days, y_cred)

        today = now_karachi().date()
        forecast_points = []
        for step in range(1, 8):
            future_x = np.array([[len(ordered_dates) - 1 + step]])
            forecast_points.append(
                {
                    "date": (today + timedelta(days=step)).isoformat(),
                    "projected_payments": max(0.0, round(float(reg_pay.predict(future_x)[0]), 2)),
                    "projected_credit": max(0.0, round(float(reg_cred.predict(future_x)[0]), 2)),
                }
            )
        forecast_section = {
            "status": "Demonstration Mode" if allow_demo_models and not sufficient_days_live else "Ready",
            "algorithm": "Ridge Regression (7-Day Horizon)",
            "points": forecast_points,
        }
    else:
        forecast_section = {
            "status": "Insufficient Data",
            "algorithm": "Ridge Regression",
            "message": (
                f"Insufficient Data: Need at least {MIN_DAYS_FOR_FORECAST} distinct days of real transactions for cash-flow forecasting "
                f"(currently {distinct_real_days} real day(s), {len({t.tx_date for t in all_txs})} total including demo)."
            ),
            "points": [],
        }

    log_audit(
        db,
        entity_type="ml_analytics",
        entity_id=None,
        action="ml_evaluation_run",
        details={"allow_demo_models": allow_demo_models, "real_customers": len(real_customers)},
        actor="ml_engine",
    )
    db.commit()

    return {
        "data_readiness": {
            "real_customers": int(len(real_customers)),
            "total_customers_including_demo": int(len(df)),
            "real_confirmed_transactions": int(len(real_txs)),
            "total_confirmed_transactions": int(len(all_txs)),
            "real_active_days": distinct_real_days,
            "allow_demo_models": allow_demo_models,
            "disclaimer": "All ML outputs are strictly advisory. The shopkeeper makes final credit decisions.",
        },
        "risk_model_note": risk_model_note,
        "customer_assessments": customer_assessments,
        "segmentation": segmentation,
        "anomaly_detection": anomaly_section,
        "cash_flow_forecast": forecast_section,
    }
