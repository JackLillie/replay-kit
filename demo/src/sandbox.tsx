import React, { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPathResolver } from "../../dist/core.mjs";
import {
  FunnelReplayHost,
  clearFunnelSession,
  markReplayMilestone,
} from "../../dist/web.mjs";
import {
  DEMO_FUNNEL_STAGES,
  DEMO_TRACKED_PATHS,
  getSharedDemoStore,
  installDemoFetchInterceptor,
} from "./store";

const store = getSharedDemoStore();
installDemoFetchInterceptor(store);

const isPreviewMode =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("__heatmap_preview");

// Ensure each sandbox visit starts a clean recorded session unless in heatmap preview mode
if (!isPreviewMode) {
  clearFunnelSession("rk_demo_sandbox_v1");
}

const resolveTrackedPath = createPathResolver({
  trackedPaths: DEMO_TRACKED_PATHS,
});

interface PlanItem {
  id: string;
  name: string;
  monthlyUsd: number;
  annualUsd: number;
  summary: string;
  tileLimit: string;
}

const PLANS: PlanItem[] = [
  {
    id: "day-hiker",
    name: "Day Hiker",
    monthlyUsd: 5,
    annualUsd: 4,
    summary: "One regional topo pack with contour lines and trailhead waypoints.",
    tileLimit: "2 GB offline cache",
  },
  {
    id: "backcountry",
    name: "Backcountry",
    monthlyUsd: 11,
    annualUsd: 9,
    summary: "All national topo sheets, slope-angle shading, and GPX route sync.",
    tileLimit: "25 GB offline cache",
  },
  {
    id: "rescue-club",
    name: "Trail Club",
    monthlyUsd: 29,
    annualUsd: 24,
    summary: "Up to six devices, shared team waypoints, and printed quad exports.",
    tileLimit: "100 GB offline cache",
  },
];

const REGIONS = [
  {
    name: "Scottish Highlands",
    scale: "1:25,000",
    updated: "Nov 2026",
    size: "420 MB",
    format: "GPX v2",
  },
  {
    name: "Lake District",
    scale: "1:25,000",
    updated: "Dec 2026",
    size: "185 MB",
    format: "GPX v2",
  },
  {
    name: "North Cascades",
    scale: "1:24,000",
    updated: "Oct 2026",
    size: "610 MB",
    format: "GPX v2",
  },
  {
    name: "Dolomites West",
    scale: "1:25,000",
    updated: "Nov 2026",
    size: "310 MB",
    format: "GPX v2",
  },
];

function CairnTopoSamplePage() {
  const [billing, setBilling] = useState<"annual" | "monthly">("annual");
  const [selectedPlanId, setSelectedPlanId] = useState<string>("backcountry");
  const [promoCode, setPromoCode] = useState<string>("");
  const [promoError, setPromoError] = useState<string | null>(null);
  const [promoAttempts, setPromoAttempts] = useState<number>(0);
  const [email, setEmail] = useState<string>("");
  const [beaconId, setBeaconId] = useState<string>("PLB-8841-NORTH");
  const [checkoutDone, setCheckoutDone] = useState<boolean>(false);
  const [orderConfirmed, setOrderConfirmed] = useState<boolean>(false);

  const selectedPlan = useMemo(
    () => PLANS.find((p) => p.id === selectedPlanId) ?? PLANS[1],
    [selectedPlanId]
  );

  const unitPrice =
    billing === "annual" ? selectedPlan.annualUsd : selectedPlan.monthlyUsd;

  const handleSelectPlan = (planId: string) => {
    setSelectedPlanId(planId);
    markReplayMilestone(`plan_${planId}`, "paywall", {
      storageKey: "rk_demo_sandbox_v1",
      funnelStages: DEMO_FUNNEL_STAGES,
    });
  };

  const handleApplyPromo = () => {
    const next = promoAttempts + 1;
    setPromoAttempts(next);
    const trimmed = promoCode.trim().toUpperCase();
    if (!trimmed) {
      setPromoError("Enter a trail club code first.");
      return;
    }
    if (trimmed === "CAIRN10") {
      setPromoError("Code CAIRN10 applied: 10% off your first billing cycle.");
      return;
    }
    setPromoError(
      `Code "${trimmed}" is expired or unrecognized. Try CAIRN10 for a valid code.`
    );
  };

  const handleCheckoutSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCheckoutDone(true);
    markReplayMilestone("checkout_start", "checkout", {
      storageKey: "rk_demo_sandbox_v1",
      funnelStages: DEMO_FUNNEL_STAGES,
    });
  };

  const handleConfirmPaid = () => {
    setOrderConfirmed(true);
    markReplayMilestone("trial_activated", "paid", {
      storageKey: "rk_demo_sandbox_v1",
      funnelStages: DEMO_FUNNEL_STAGES,
    });
  };

  return (
    <>
      <FunnelReplayHost
        enabled={!isPreviewMode}
        apiBasePath="/__demo_api/replays"
        sampleRate={1}
        buildId="demo-0.2.0"
        storageKey="rk_demo_sandbox_v1"
        pathname="/sandbox.html"
        resolveTrackedPath={resolveTrackedPath}
        funnelStages={DEMO_FUNNEL_STAGES}
        terminalStages={["paid"]}
        flushImmediateStages={["engage", "paywall", "checkout", "paid"]}
        maskAllInputs={true}
        blockSelector="[data-replay-block], .rr-block"
      />

      <div className="ct-page">
        <header className="ct-header">
          <div className="ct-wrap ct-header-row">
            <a href="#top" className="ct-brand" data-track-id="brand-home">
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#1D5B41"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 19L10 7l4 6 3-4 4 10H3z" />
              </svg>
              <span>Cairn Topo</span>
            </a>
            <nav className="ct-nav" aria-label="Primary">
              <a href="#coverage" data-track-id="nav-coverage">
                Coverage
              </a>
              <a href="#plans" data-track-id="nav-plans">
                Plans
              </a>
              <a href="#checkout" data-track-id="nav-checkout">
                Checkout
              </a>
            </nav>
          </div>
        </header>

        <main id="top" className="ct-wrap ct-main">
          <section className="ct-hero" data-section="hero">
            <h1>Offline topo maps built for trips without signal.</h1>
            <p className="ct-lead">
              Download vector contour sheets, slope-angle overlays, and GPX tracks
              before you leave the trailhead. One flat subscription with no ad trackers.
            </p>
            <div className="ct-actions">
              <a
                href="#plans"
                className="ct-btn ct-btn-primary"
                data-track-id="hero-choose-plan"
                data-track-cta="true"
                onClick={() => {
                  markReplayMilestone("hero_cta", "engage", {
                    storageKey: "rk_demo_sandbox_v1",
                    funnelStages: DEMO_FUNNEL_STAGES,
                  });
                }}
              >
                Choose a plan
              </a>
              <a
                href="#coverage"
                className="ct-btn ct-btn-secondary"
                data-track-id="hero-inspect-sheets"
              >
                Inspect map sheets
              </a>
            </div>
          </section>

          <section id="coverage" className="ct-section" data-section="coverage">
            <div className="ct-section-head">
              <h2>Regional offline packs</h2>
              <p>
                Updated quarterly from national survey elevation data. Clicking the
                non-interactive GPX tag below demonstrates dead-click capture.
              </p>
            </div>

            <div className="ct-table-wrap">
              <table className="ct-table">
                <thead>
                  <tr>
                    <th>Region</th>
                    <th>Scale</th>
                    <th>Updated</th>
                    <th>Download size</th>
                    <th>Format</th>
                  </tr>
                </thead>
                <tbody>
                  {REGIONS.map((r) => (
                    <tr key={r.name}>
                      <td className="ct-strong">{r.name}</td>
                      <td>{r.scale}</td>
                      <td>{r.updated}</td>
                      <td>{r.size}</td>
                      <td>
                        <span
                          className="ct-tag"
                          data-track-id="gpx-v2-badge"
                        >
                          {r.format}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section id="plans" className="ct-section" data-section="plans">
            <div className="ct-section-head ct-plan-head">
              <div>
                <h2>Subscription plans</h2>
                <p>Select a billing cadence and tier to configure your offline pack.</p>
              </div>
              <fieldset className="ct-billing-group">
                <legend className="ct-sr-only">Billing period</legend>
                <label
                  className={
                    billing === "annual"
                      ? "ct-radio-opt ct-radio-active"
                      : "ct-radio-opt"
                  }
                  data-track-id="billing-annual"
                >
                  <input
                    type="radio"
                    name="billing"
                    value="annual"
                    checked={billing === "annual"}
                    onChange={() => setBilling("annual")}
                  />
                  <span>Annual billing</span>
                </label>
                <label
                  className={
                    billing === "monthly"
                      ? "ct-radio-opt ct-radio-active"
                      : "ct-radio-opt"
                  }
                  data-track-id="billing-monthly"
                >
                  <input
                    type="radio"
                    name="billing"
                    value="monthly"
                    checked={billing === "monthly"}
                    onChange={() => setBilling("monthly")}
                  />
                  <span>Monthly billing</span>
                </label>
              </fieldset>
            </div>

            <fieldset className="ct-plan-list">
              <legend className="ct-sr-only">Choose plan tier</legend>
              {PLANS.map((plan) => {
                const active = plan.id === selectedPlanId;
                const price =
                  billing === "annual" ? plan.annualUsd : plan.monthlyUsd;
                return (
                  <label
                    key={plan.id}
                    className={
                      active ? "ct-plan-row ct-plan-row-active" : "ct-plan-row"
                    }
                    data-track-id={`plan-${plan.id}`}
                  >
                    <input
                      type="radio"
                      name="plan"
                      value={plan.id}
                      checked={active}
                      onChange={() => handleSelectPlan(plan.id)}
                    />
                    <div className="ct-plan-copy">
                      <div className="ct-plan-title">{plan.name}</div>
                      <div className="ct-plan-desc">{plan.summary}</div>
                    </div>
                    <div className="ct-plan-meta">
                      <div className="ct-plan-price">${price}/mo</div>
                      <div className="ct-plan-limit">{plan.tileLimit}</div>
                    </div>
                  </label>
                );
              })}
            </fieldset>
          </section>

          <section id="checkout" className="ct-section" data-section="checkout">
            <div className="ct-section-head">
              <h2>Start your 14-day offline trial</h2>
              <p>
                Selected: <strong>{selectedPlan.name}</strong> at{" "}
                <strong>${unitPrice}/month</strong> (
                {billing === "annual" ? "billed annually" : "billed monthly"}).
                Cancel anytime before day 14 for $0.
              </p>
            </div>

            <form className="ct-form" onSubmit={handleCheckoutSubmit}>
              <div className="ct-field">
                <label htmlFor="ct-promo">Trail club promo code (optional)</label>
                <div className="ct-inline-row">
                  <input
                    id="ct-promo"
                    type="text"
                    value={promoCode}
                    onChange={(e) => setPromoCode(e.target.value)}
                    placeholder="Try SPRING25 or CAIRN10"
                    data-track-id="promo-input"
                  />
                  <button
                    type="button"
                    className="ct-btn ct-btn-secondary"
                    data-track-id="apply-promo"
                    onClick={handleApplyPromo}
                  >
                    Apply code
                  </button>
                </div>
                {promoError ? (
                  <p className="ct-field-note" role="status">
                    {promoError}
                  </p>
                ) : null}
              </div>

              <div className="ct-field">
                <label htmlFor="ct-email">
                  Account email (automatically masked in session replays)
                </label>
                <input
                  id="ct-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="hiker@cairntopo.example"
                  data-track-id="email-input"
                />
              </div>

              <div className="ct-blocked-zone" data-replay-block="true">
                <div className="ct-blocked-title">
                  Private emergency beacon ID (excluded via data-replay-block)
                </div>
                <p className="ct-blocked-desc">
                  Elements marked with <code>data-replay-block</code> are omitted
                  from rrweb DOM snapshots and ignored by click target capture.
                </p>
                <input
                  id="ct-beacon"
                  type="text"
                  aria-label="Emergency beacon ID"
                  value={beaconId}
                  onChange={(e) => setBeaconId(e.target.value)}
                />
              </div>

              <div className="ct-submit-row">
                <button
                  type="submit"
                  className="ct-btn ct-btn-primary"
                  data-track-id="start-trial-cta"
                  data-track-cta="true"
                >
                  Start 14-day trial
                </button>
                {checkoutDone && !orderConfirmed ? (
                  <button
                    type="button"
                    className="ct-btn ct-btn-secondary"
                    data-track-id="confirm-trial-paid"
                    onClick={handleConfirmPaid}
                  >
                    Complete demo activation
                  </button>
                ) : null}
              </div>

              {checkoutDone ? (
                <div className="ct-confirm" role="status">
                  {orderConfirmed
                    ? `Trial activated for ${selectedPlan.name}. The "paid" milestone was recorded and flushed to the in-browser store.`
                    : `Checkout milestone recorded for ${selectedPlan.name}. Switch to Session replays or Heatmaps in the top bar to inspect this recording.`}
                </div>
              ) : null}
            </form>
          </section>

          <section className="ct-section" data-section="faq">
            <h2>Common questions</h2>
            <div className="ct-faq">
              <details data-track-id="faq-offline">
                <summary>Do downloaded topo tiles expire if I stay offline for a week?</summary>
                <p>
                  No. Once a regional sheet is cached on your phone, it stays readable
                  without cell service until you manually clear storage.
                </p>
              </details>
              <details data-track-id="faq-privacy">
                <summary>What happens to my inputs inside this replay-kit demo?</summary>
                <p>
                  Everything stays inside your browser tab memory. Text inputs are masked
                  by replay-kit before compression, and the beacon field is blocked from
                  the DOM snapshot entirely.
                </p>
              </details>
            </div>
          </section>
        </main>
      </div>
    </>
  );
}

const rootEl = document.getElementById("sandbox-root");
if (rootEl) {
  createRoot(rootEl).render(<CairnTopoSamplePage />);
}
