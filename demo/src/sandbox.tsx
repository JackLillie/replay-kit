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

const MAP_W = 880;
const MAP_H = 250;

function terrain(x: number, y: number): number {
  const hill = (cx: number, cy: number, sx: number, sy: number, h: number) =>
    h * Math.exp(-(((x - cx) * (x - cx)) / sx + ((y - cy) * (y - cy)) / sy));
  return (
    hill(0.63, 0.42, 0.035, 0.16, 1) +
    hill(0.3, 0.62, 0.03, 0.12, 0.72) +
    hill(0.9, 0.85, 0.02, 0.09, 0.5) +
    hill(0.06, 0.1, 0.012, 0.08, 0.42) +
    0.035 * Math.sin(11 * x + 1.3) * Math.cos(6 * y + 0.4)
  );
}

/** Marching squares over the terrain: real contour lines that never cross. */
function contourPath(level: number): string {
  const cols = 88;
  const rows = 30;
  const cw = MAP_W / cols;
  const ch = MAP_H / rows;
  const val = (i: number, j: number) => terrain(i / cols, j / rows);
  const t = (a: number, b: number) => (level - a) / (b - a || 1e-9);
  let d = "";
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = val(i, j);
      const b = val(i + 1, j);
      const c = val(i + 1, j + 1);
      const e = val(i, j + 1);
      const pts: Array<[number, number]> = [];
      if (a > level !== b > level) pts.push([(i + t(a, b)) * cw, j * ch]);
      if (b > level !== c > level) pts.push([(i + 1) * cw, (j + t(b, c)) * ch]);
      if (e > level !== c > level) pts.push([(i + t(e, c)) * cw, (j + 1) * ch]);
      if (a > level !== e > level) pts.push([i * cw, (j + t(a, e)) * ch]);
      for (let k = 0; k + 1 < pts.length; k += 2) {
        d += `M${pts[k][0].toFixed(1)} ${pts[k][1].toFixed(1)}L${pts[k + 1][0].toFixed(1)} ${pts[k + 1][1].toFixed(1)}`;
      }
    }
  }
  return d;
}

const CONTOUR_LEVELS = [0.1, 0.18, 0.26, 0.34, 0.42, 0.5, 0.58, 0.66, 0.74, 0.82, 0.9];

function MapSheet() {
  const contours = useMemo(
    () => CONTOUR_LEVELS.map((lv, i) => ({ d: contourPath(lv), index: i % 4 === 1 })),
    []
  );
  const grid = [110, 220, 330, 440, 550, 660, 770];
  return (
    <div className="ct-map" role="img" aria-label="Sample contour map of a two-summit ridge with a marked route">
      <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`} preserveAspectRatio="xMidYMid slice">
        {grid.map((x, i) => (
          <g key={x}>
            <line x1={x} y1={0} x2={x} y2={MAP_H} stroke="#B8CDE0" strokeWidth="1" />
            <text x={x + 4} y={13} fontSize="10" fill="#5F7F9E">
              {16 + i}
            </text>
          </g>
        ))}
        {[83, 166].map((y, i) => (
          <g key={y}>
            <line x1={0} y1={y} x2={MAP_W} y2={y} stroke="#B8CDE0" strokeWidth="1" />
            <text x={4} y={y - 4} fontSize="10" fill="#5F7F9E">
              {72 - i}
            </text>
          </g>
        ))}
        {contours.map((c, i) => (
          <path
            key={i}
            d={c.d}
            fill="none"
            stroke="#A9713C"
            strokeWidth={c.index ? 1.5 : 0.7}
            strokeLinecap="round"
          />
        ))}
        <path
          d="M40 232 C120 210 170 190 232 168 S330 150 392 138 S500 120 548 108"
          fill="none"
          stroke="#1B1D1A"
          strokeWidth="1.6"
          strokeDasharray="7 5"
        />
        <path d="M548 96 l7 12 h-14 z" fill="#1B1D1A" />
        <text x={562} y={106} fontSize="12" fontWeight="600" fill="#1B1D1A">
          1,345 m
        </text>
        <path d="M258 152 l6 10 h-12 z" fill="#1B1D1A" />
        <text x={270} y={161} fontSize="12" fontWeight="600" fill="#1B1D1A">
          1,021 m
        </text>
        <g transform={`translate(${MAP_W - 170} ${MAP_H - 22})`}>
          <rect x={0} y={0} width={50} height={5} fill="#1B1D1A" />
          <rect x={50} y={0} width={50} height={5} fill="#FFFFFF" stroke="#1B1D1A" strokeWidth="1" />
          <text x={0} y={-4} fontSize="10" fill="#1B1D1A">
            0
          </text>
          <text x={92} y={-4} fontSize="10" fill="#1B1D1A">
            1 km
          </text>
          <text x={108} y={6} fontSize="10" fill="#1B1D1A">
            1:25,000
          </text>
        </g>
      </svg>
    </div>
  );
}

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
      setPromoError("Type a code first.");
      return;
    }
    if (trimmed === "CAIRN10") {
      setPromoError("CAIRN10 applied: 10% off your first payment.");
      return;
    }
    setPromoError(`“${trimmed}” has expired or is not a Cairn Topo code.`);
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
        pathname="/plans.html"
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
            <a href="#top" className="ct-brand ct-serif" data-track-id="brand-home">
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

        <MapSheet />

        <main id="top" className="ct-wrap ct-main">
          <section className="ct-hero" data-section="hero">
            <h1 className="ct-serif">Topo maps that still work with no signal.</h1>
            <p className="ct-lead">
              Download contour sheets, slope shading and GPX tracks before you
              leave the trailhead. One flat subscription, every region.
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
                className="ct-textlink"
                data-track-id="hero-inspect-sheets"
              >
                See which regions are covered
              </a>
            </div>
          </section>

          <section id="coverage" className="ct-section" data-section="coverage">
            <div className="ct-section-head">
              <h2 className="ct-serif">Regional packs</h2>
              <p>
                Redrawn every quarter from national survey elevation data. Each
                pack downloads once and stays on your phone.
              </p>
            </div>

            <div>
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
                <h2 className="ct-serif">Plans</h2>
                <p>Pick how you pay and how much map you carry.</p>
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
                  <span>Pay yearly</span>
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
                  <span>Pay monthly</span>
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
              <h2 className="ct-serif">Start a 14-day trial</h2>
              <p>
                <strong>{selectedPlan.name}</strong>, <strong>${unitPrice} a month</strong>{" "}
                {billing === "annual" ? "billed yearly" : "billed monthly"}. Cancel
                before day 14 and you pay nothing.
              </p>
            </div>

            <form className="ct-form" onSubmit={handleCheckoutSubmit}>
              <div className="ct-field">
                <label htmlFor="ct-promo">Promo code, if you have one</label>
                <div className="ct-inline-row">
                  <input
                    id="ct-promo"
                    type="text"
                    value={promoCode}
                    onChange={(e) => setPromoCode(e.target.value)}
                    placeholder="SPRING25"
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
                <label htmlFor="ct-email">Email</label>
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

              <div className="ct-field rr-block" data-replay-block="true">
                <label htmlFor="ct-beacon">Emergency beacon ID</label>
                <input
                  id="ct-beacon"
                  type="text"
                  value={beaconId}
                  onChange={(e) => setBeaconId(e.target.value)}
                />
                <p className="ct-field-hint">
                  Printed on your locator beacon. Shared only with mountain rescue.
                </p>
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
                    Confirm and start trial
                  </button>
                ) : null}
              </div>

              {checkoutDone ? (
                <p className="ct-confirm" role="status">
                  {orderConfirmed
                    ? `Your ${selectedPlan.name} trial has started. Regional packs are ready to download.`
                    : `One more step: confirm to start your ${selectedPlan.name} trial.`}
                </p>
              ) : null}
            </form>
          </section>

          <section className="ct-section" data-section="faq">
            <h2 className="ct-serif">Questions</h2>
            <div className="ct-faq">
              <details data-track-id="faq-offline">
                <summary>Do downloaded maps expire if I stay offline for a week?</summary>
                <p>
                  No. Once a regional pack is on your phone it stays readable with
                  no signal until you delete it.
                </p>
              </details>
              <details data-track-id="faq-devices">
                <summary>Can I use my maps on two phones?</summary>
                <p>
                  Day Hiker and Backcountry cover two devices. Trail Club covers
                  six and lets the group share waypoints.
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
