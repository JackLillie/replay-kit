export const REPLAY_KIT_UI_CSS = `
.rk-root {
  --rk-accent: #14181C;
  --rk-on-accent: #FFFFFF;
  --rk-paper: #FFFFFF;
  --rk-desk: #ECEEF0;
  --rk-rule: #D9DDE1;
  --rk-rule-strong: #B9C0C7;
  --rk-ink: #14181C;
  --rk-ink-2: #4A535C;
  --rk-ink-3: #77818B;
  --rk-select: #E6EAEE;
  --rk-hover: #F3F5F6;
  --rk-rage: #C8281E;
  --rk-dead: #A8590A;
  --rk-error-bg: #FBE9E7;
  --rk-height: 100vh;
  height: var(--rk-height);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--rk-paper);
  color: var(--rk-ink);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
  font-size: 13px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
}
.rk-root[data-rk-theme="dark"] {
  --rk-accent: #ECEEF0;
  --rk-on-accent: #14181C;
  --rk-paper: #1B1E22;
  --rk-desk: #121416;
  --rk-rule: #30353B;
  --rk-rule-strong: #4A515A;
  --rk-ink: #ECEEF0;
  --rk-ink-2: #A9B1BA;
  --rk-ink-3: #7C8690;
  --rk-select: #2A2F35;
  --rk-hover: #23272C;
  --rk-rage: #FF6B5E;
  --rk-dead: #F2A541;
  --rk-error-bg: #3A1D1A;
}
.rk-root *, .rk-root *::before, .rk-root *::after { box-sizing: border-box; }
.rk-root button, .rk-root select, .rk-root input { font: inherit; }
.rk-root :focus-visible { outline: 2px solid var(--rk-ink); outline-offset: 1px; }

.rk-header {
  min-height: 46px;
  border-bottom: 1px solid var(--rk-rule);
  padding: 0 16px;
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  justify-content: space-between;
  column-gap: 20px;
  flex-shrink: 0;
}
.rk-header-left { display: flex; flex-wrap: wrap; align-items: stretch; column-gap: 24px; min-width: 0; }
.rk-brand { display: flex; align-items: center; font-weight: 600; font-size: 14px; min-height: 46px; }
.rk-nav { display: flex; align-items: stretch; gap: 20px; }
.rk-nav-link {
  display: inline-flex; align-items: center; min-height: 46px;
  color: var(--rk-ink-2); text-decoration: none; font-weight: 500;
  border-bottom: 2px solid transparent; margin-bottom: -1px;
}
.rk-nav-link:hover { color: var(--rk-ink); }
.rk-nav-link.rk-active { color: var(--rk-ink); font-weight: 600; border-bottom-color: var(--rk-ink); }
.rk-header-right { display: flex; align-items: center; gap: 14px; min-height: 46px; color: var(--rk-ink-2); }

.rk-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  border-radius: 3px; border: 1px solid var(--rk-rule-strong); background: var(--rk-paper);
  color: var(--rk-ink); padding: 5px 10px; font-weight: 500; cursor: pointer;
}
.rk-btn:hover { background: var(--rk-hover); }
.rk-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.rk-btn-primary { background: var(--rk-accent); border-color: var(--rk-accent); color: var(--rk-on-accent); min-width: 84px; }
.rk-btn-primary:hover { background: var(--rk-accent); opacity: 0.9; }
.rk-btn-quiet { border-color: transparent; background: transparent; color: var(--rk-ink-2); padding: 5px 6px; }
.rk-btn-quiet:hover { color: var(--rk-ink); background: var(--rk-hover); }
.rk-link { color: var(--rk-ink-2); text-decoration: underline; text-underline-offset: 2px; display: inline-flex; align-items: center; gap: 4px; }
.rk-link:hover { color: var(--rk-ink); }

.rk-main { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.rk-workspace { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.rk-toolbar {
  border-bottom: 1px solid var(--rk-rule);
  padding: 8px 16px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  flex-shrink: 0;
}
.rk-select, .rk-input {
  border-radius: 3px; background-color: var(--rk-paper); border: 1px solid var(--rk-rule-strong);
  padding: 5px 8px; color: var(--rk-ink); max-width: 100%; line-height: 1.4;
}
.rk-select {
  appearance: none; -webkit-appearance: none; cursor: pointer;
  padding-right: 26px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6' fill='none'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%234A535C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 9px center; background-size: 10px 6px;
}
.rk-select:hover { border-color: var(--rk-ink-3); }
.rk-select-quiet { border-color: transparent; padding-left: 2px; color: var(--rk-ink-2); field-sizing: content; }
.rk-filters { display: contents; }
.rk-filters-toggle { display: none; }
.rk-root[data-rk-theme="dark"] .rk-select {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6' fill='none'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%23A9B1BA' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}
.rk-check { display: inline-flex; align-items: center; gap: 6px; color: var(--rk-ink-2); cursor: pointer; user-select: none; }
.rk-check input { accent-color: var(--rk-accent); margin: 0; }
.rk-toolbar-stats { margin-left: auto; display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; color: var(--rk-ink-2); }
.rk-toolbar-stats .rk-select-quiet { margin-left: -10px; }
.rk-toolbar-refresh { margin-left: 6px; }
.rk-error {
  background: var(--rk-error-bg); border-bottom: 1px solid var(--rk-rule);
  padding: 8px 16px; color: var(--rk-rage);
}
.rk-rage { color: var(--rk-rage); }
.rk-dead { color: var(--rk-dead); }
.rk-note { color: var(--rk-ink-3); }
.rk-num { text-align: right; }
.rk-truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rk-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.rk-empty { padding: 20px 16px; color: var(--rk-ink-2); max-width: 46ch; }
.rk-empty strong { display: block; color: var(--rk-ink); font-weight: 600; margin-bottom: 2px; }

.rk-grid-replay {
  flex: 1; min-height: 0; display: grid;
  grid-template-columns: minmax(404px, 30%) minmax(0, 1fr);
  grid-template-rows: fit-content(46%) minmax(0, 1fr);
  grid-template-areas: "list deck" "log deck";
}
.rk-grid-heat { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr) 340px; min-height: 0; }
.rk-pane-list { grid-area: list; border-right: 1px solid var(--rk-rule); overflow-y: auto; min-height: 0; }
.rk-pane-log {
  grid-area: log; border-right: 1px solid var(--rk-rule); border-top: 1px solid var(--rk-ink);
  min-height: 0; display: flex; flex-direction: column; overflow: hidden;
}
.rk-log-scroll { flex: 1; min-height: 0; overflow-y: auto; position: relative; }
.rk-pane-side { border-left: 1px solid var(--rk-rule); overflow-y: auto; min-height: 0; padding: 4px 0 24px; }
.rk-pane-side .rk-table th, .rk-pane-side .rk-table td { padding-left: 14px; padding-right: 14px; }
.rk-deck { grid-area: deck; display: flex; flex-direction: column; min-width: 0; min-height: 0; }

.rk-srow-head, .rk-srow {
  display: grid; grid-template-columns: 70px minmax(0, 1fr) 38px 48px 80px;
  column-gap: 12px; padding: 0 12px;
}
.rk-srow-head {
  position: sticky; top: 0; z-index: 1; background: var(--rk-paper); align-items: center;
  border-bottom: 1px solid var(--rk-rule); color: var(--rk-ink-3); font-size: 12px; height: 30px; white-space: nowrap;
}
.rk-srow {
  width: 100%; text-align: left; background: transparent; border: 0; color: var(--rk-ink);
  border-bottom: 1px solid var(--rk-rule); padding-top: 7px; padding-bottom: 7px; cursor: pointer; align-items: start;
}
.rk-srow:hover { background: var(--rk-hover); }
.rk-srow.rk-active { background: var(--rk-select); }
.rk-srow-when { display: inline-flex; align-items: center; gap: 6px; color: var(--rk-ink-2); white-space: nowrap; }
.rk-srow-when svg { flex-shrink: 0; }
.rk-srow-two { min-width: 0; display: flex; flex-direction: column; }
.rk-srow-sub { font-size: 12px; color: var(--rk-ink-3); white-space: nowrap; }
.rk-srow-sub.rk-rage { color: var(--rk-rage); }
.rk-srow-country { padding-left: 20px; }
.rk-stage-cell { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.rk-meter { display: flex; gap: 2px; }
.rk-meter i { display: block; width: 9px; height: 4px; background: var(--rk-rule-strong); }
.rk-meter i.rk-on { background: var(--rk-ink); }

.rk-deck-bar {
  min-height: 36px; border-bottom: 1px solid var(--rk-rule);
  padding: 4px 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px;
  flex-shrink: 0; color: var(--rk-ink-2);
}
.rk-deck-actions { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
.rk-stage-wrap {
  flex: 1 1 0; min-height: 200px; display: flex; align-items: center; justify-content: center;
  overflow: hidden; padding: 16px; position: relative; background: var(--rk-desk);
}
.rk-player-frame { border-radius: 4px; overflow: hidden; border: 1px solid var(--rk-rule-strong); background: #fff; flex-shrink: 0; }

.rk-transport {
  border-top: 1px solid var(--rk-rule); padding: 7px 14px;
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; flex-shrink: 0;
}
.rk-transport-left { display: flex; align-items: center; gap: 14px; }
.rk-transport-right { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.rk-timecode { font-size: 20px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; }
.rk-timecode span { color: var(--rk-ink-3); font-weight: 400; }
.rk-segmented { display: inline-flex; border-radius: 3px; border: 1px solid var(--rk-rule-strong); overflow: hidden; }
.rk-segmented button {
  background: var(--rk-paper); border: 0; border-left: 1px solid var(--rk-rule-strong); color: var(--rk-ink-2);
  padding: 5px 9px; cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
}
.rk-segmented button:first-child { border-left: 0; }
.rk-segmented button:hover { color: var(--rk-ink); background: var(--rk-hover); }
.rk-segmented button.rk-active { background: var(--rk-ink); color: var(--rk-paper); }

.rk-tape { border-top: 1px solid var(--rk-rule); padding: 5px 14px 8px; flex-shrink: 0; user-select: none; }
.rk-tape-grid { display: grid; grid-template-columns: 118px minmax(0, 1fr); column-gap: 10px; }
.rk-tape-labels { display: flex; flex-direction: column; padding-top: 22px; }
.rk-tape-label { height: 18px; display: flex; align-items: center; font-size: 12px; color: var(--rk-ink-2); white-space: nowrap; }
.rk-tape-track { position: relative; cursor: pointer; min-width: 0; margin-right: 12px; }
.rk-tape-ruler { position: relative; height: 22px; font-size: 11px; color: var(--rk-ink-3); }
.rk-tape-ruler span { position: absolute; top: 0; transform: translateX(-50%); white-space: nowrap; }
.rk-tape-ruler span:first-child { transform: none; }
.rk-tape-ruler span.rk-tape-end { left: auto; right: 0; transform: none; }
.rk-tape-lane { position: relative; height: 18px; border-top: 1px solid var(--rk-rule); }
.rk-tape-lane:last-of-type { border-bottom: 1px solid var(--rk-rule); }
.rk-tape-span { position: absolute; top: 7px; height: 4px; background: var(--rk-ink-3); pointer-events: none; }
.rk-tick { position: absolute; top: 3px; width: 2px; height: 12px; margin-left: -1px; background: var(--rk-ink); pointer-events: none; }
.rk-tick-rage { width: 3px; background: var(--rk-rage); }
.rk-tick-dead { width: 3px; background: var(--rk-dead); }
.rk-tick-page { top: 6px; height: 6px; width: 6px; margin-left: -3px; background: var(--rk-ink-2); }
.rk-tick-step { top: 5px; width: 8px; height: 8px; margin-left: -4px; transform: rotate(45deg); background: var(--rk-ink); }
.rk-playhead { position: absolute; top: 13px; bottom: 0; width: 1px; background: var(--rk-accent); pointer-events: none; }
.rk-playhead::before {
  content: ""; position: absolute; top: 0; left: -4px; width: 9px; height: 8px; background: var(--rk-accent);
}

.rk-facts { margin: 0; padding: 9px 12px; display: flex; flex-wrap: wrap; gap: 3px 20px; flex-shrink: 0; border-bottom: 1px solid var(--rk-rule); }
.rk-facts div { display: flex; gap: 6px; min-width: 0; }
.rk-facts dt { color: var(--rk-ink-3); }
.rk-facts dd { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 280px; }

.rk-table { width: 100%; border-collapse: collapse; }
.rk-table th {
  text-align: left; font-weight: 400; font-size: 12px; color: var(--rk-ink-3);
  padding: 7px 12px; border-top: 1px solid var(--rk-rule); border-bottom: 1px solid var(--rk-rule); white-space: nowrap;
}
.rk-table td { padding: 7px 12px; border-bottom: 1px solid var(--rk-rule); vertical-align: top; }
.rk-table th.rk-num, .rk-table td.rk-num { text-align: right; }
.rk-table td.rk-wrap { word-break: break-word; }
.rk-log thead th { position: sticky; top: 0; z-index: 1; background: var(--rk-paper); border-top: 0; }
.rk-log tbody tr { cursor: pointer; }
.rk-log tbody tr:hover { background: var(--rk-hover); }
.rk-log tbody tr.rk-current { background: var(--rk-select); }
.rk-log td:first-child, .rk-log th:first-child { width: 52px; }
.rk-log td:nth-child(2), .rk-log th:nth-child(2) { width: 116px; white-space: nowrap; }
.rk-side-title { margin: 0; padding: 16px 14px 8px; font-size: 13px; font-weight: 600; }
.rk-bar { display: block; height: 4px; background: var(--rk-rule); margin-top: 4px; }
.rk-reach { display: flex; align-items: center; gap: 10px; }
.rk-reach > span:first-child { flex: 0 0 68px; white-space: nowrap; }
.rk-reach .rk-bar { flex: 1 1 auto; margin-top: 0; }
.rk-table-tight td { padding-top: 5px; padding-bottom: 5px; }
.rk-bar i { display: block; height: 100%; background: var(--rk-ink); }
.rk-key { list-style: none; margin: 0; padding: 12px 14px 0; display: flex; flex-wrap: wrap; gap: 6px 16px; color: var(--rk-ink-2); }
.rk-key li { display: inline-flex; align-items: center; gap: 6px; }
.rk-swatch { width: 10px; height: 10px; display: inline-block; }
.rk-swatch-line { width: 16px; height: 0; border-top: 2px dashed var(--rk-ink); display: inline-block; }
.rk-swatch-pin { width: 12px; height: 12px; border-radius: 999px; border: 3px solid var(--rk-ink); background: transparent; display: inline-block; box-sizing: border-box; }
.rk-rank {
  display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 4px;
  background: var(--rk-ink); color: var(--rk-paper); font-size: 11px; font-weight: 600; margin-right: 8px; vertical-align: 1px;
}
.rk-side-note { margin: 0; padding: 8px 14px 0; color: var(--rk-ink-2); font-size: 12px; }
.rk-side-more { margin: 8px 14px 0; }
.rk-heat-hint { display: none; margin: 0; padding: 8px 14px 0; font-size: 12px; color: var(--rk-ink-3); }
.rk-filters-summary { display: none; color: var(--rk-ink-2); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.rk-heat-stage { overflow: auto; background: var(--rk-desk); padding: 16px; min-width: 0; min-height: 0; }
.rk-heat-fit { margin: 0 auto; position: relative; }
.rk-heat-frame {
  position: absolute; top: 0; left: 0; transform-origin: top left;
  border: 1px solid var(--rk-rule-strong); border-radius: 4px; overflow: hidden; background: #fff;
}
.rk-heat-canvas { position: absolute; inset: 0; pointer-events: none; }
.rk-heat-native { display: flex; align-items: center; justify-content: center; background: var(--rk-paper); color: var(--rk-ink-2); padding: 24px; text-align: center; }

.rk-auth-gate { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; }
.rk-auth-form { max-width: 360px; width: 100%; display: flex; flex-direction: column; gap: 12px; }
.rk-auth-form h1 { margin: 0; font-size: 18px; font-weight: 600; }
.rk-auth-form p { margin: 0; color: var(--rk-ink-2); }

@media (max-width: 900px) {
  .rk-root { height: auto; min-height: var(--rk-height); overflow: visible; }
  .rk-grid-replay, .rk-grid-heat { display: block; }
  .rk-pane-list { border-right: 0; border-bottom: 1px solid var(--rk-rule); max-height: 236px; }
  .rk-pane-log { border-right: 0; overflow: visible; display: block; }
  .rk-log-scroll { overflow: visible; }
  .rk-log thead th { position: static; }
  .rk-pane-side { border-left: 0; border-top: 1px solid var(--rk-rule); }
  .rk-stage-wrap { flex: none; min-height: 120px; padding: 0; }
  .rk-player-frame { border-radius: 0; border-left: 0; border-right: 0; }
  .rk-heat-stage { padding: 12px; max-height: 70vh; border-bottom: 1px solid var(--rk-rule-strong); }
  .rk-filters-toggle { display: inline-flex; }
  .rk-filters-summary { display: block; flex: 1 1 0; }
  .rk-filters-open .rk-filters-summary { display: none; }
  .rk-toolbar-refresh { margin-left: auto; }
  .rk-filters { display: none; order: 3; width: 100%; flex-wrap: wrap; align-items: center; gap: 8px; }
  .rk-filters-open .rk-filters { display: flex; }
  .rk-toolbar-stats { order: 4; width: 100%; margin-left: 0; }
  .rk-toolbar-stats .rk-select-quiet { margin-left: -10px; }
  .rk-tape-grid { grid-template-columns: 96px minmax(0, 1fr); }
  .rk-srow-head, .rk-srow { grid-template-columns: 76px minmax(0, 1fr) 34px 44px 72px; column-gap: 8px; }
  .rk-url-origin { display: none; }
  .rk-heat-hint { display: block; }
}

/* rrweb replayer presentation */
.replayer-wrapper { position: relative; }
.replayer-wrapper > iframe { border: 0; background: #fff; }
.replayer-mouse {
  position: absolute; width: 22px; height: 22px; margin-left: -3px; margin-top: -2px; pointer-events: none; z-index: 20;
  background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 22 22'%3E%3Cpath d='M3 2v15.5l4.3-4 2.9 6.6 2.7-1.2-2.9-6.5H16z' fill='%2314181C' stroke='%23fff' stroke-width='1.4' stroke-linejoin='round'/%3E%3C/svg%3E") no-repeat 0 0 / 22px 22px;
  transition: left 0.05s linear, top 0.05s linear;
}
.replayer-mouse::after {
  content: ""; position: absolute; left: -12px; top: -13px; width: 30px; height: 30px; border-radius: 999px;
  border: 2px solid var(--rk-accent); opacity: 0;
}
.replayer-mouse.active::after { animation: rk-click 0.3s ease-out; }
.rk-stage-wrap[data-rage="1"] .replayer-mouse::after { border: 3px solid var(--rk-rage); opacity: 1; animation: none; }
@keyframes rk-click { from { opacity: 0.9; transform: scale(0.35); } to { opacity: 0; transform: scale(1.1); } }
@media (prefers-reduced-motion: reduce) { .replayer-mouse.active::after { animation: none; opacity: 0.8; } }
.replayer-mouse-tail { position: absolute; top: 0; left: 0; pointer-events: none; z-index: 19; }
`;
