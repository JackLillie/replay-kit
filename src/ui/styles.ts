export const REPLAY_KIT_UI_CSS = `
.rk-root {
  --rk-accent: #5B34E6;
  --rk-accent-hover: #4F29D6;
  --rk-accent-soft: rgba(91, 52, 230, 0.22);
  --rk-bg: #0B0F1A;
  --rk-panel: #0F1524;
  --rk-rail: #0D1220;
  --rk-card: #111829;
  --rk-stage: #080B13;
  --rk-border: rgba(30, 41, 59, 0.85);
  --rk-text: #F1F5F9;
  --rk-muted: #94A3B8;
  --rk-subtle: #64748B;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--rk-bg);
  color: var(--rk-text);
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  box-sizing: border-box;
}
.rk-root *, .rk-root *::before, .rk-root *::after { box-sizing: border-box; }
.rk-header {
  height: 56px;
  border-bottom: 1px solid var(--rk-border);
  background: var(--rk-panel);
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-shrink: 0;
}
.rk-header-left { display: flex; align-items: center; gap: 20px; min-width: 0; }
.rk-brand { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; color: #fff; white-space: nowrap; }
.rk-brand-icon {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border-radius: 8px; background: var(--rk-accent); color: #fff;
}
.rk-nav { display: flex; align-items: center; gap: 6px; }
.rk-nav-link {
  display: inline-flex; align-items: center; gap: 6px; border-radius: 8px;
  padding: 6px 12px; font-size: 13px; font-weight: 500; text-decoration: none;
  color: #CBD5E1; transition: background 120ms, color 120ms;
}
.rk-nav-link:hover { background: rgba(30, 41, 59, 0.85); color: #fff; }
.rk-nav-link.rk-active { background: var(--rk-accent); color: #fff; }
.rk-header-right { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--rk-muted); }
.rk-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  border-radius: 8px; border: 1px solid #334155; background: transparent;
  color: #E2E8F0; padding: 6px 10px; font-size: 12px; font-weight: 500;
  cursor: pointer; transition: background 120ms, border-color 120ms;
}
.rk-btn:hover { background: #1E293B; }
.rk-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.rk-btn-primary {
  background: var(--rk-accent); border-color: var(--rk-accent); color: #fff;
}
.rk-btn-primary:hover { background: var(--rk-accent-hover); }
.rk-btn-danger { color: #F87171; border-color: transparent; padding: 4px 6px; }
.rk-btn-danger:hover { background: rgba(127, 29, 29, 0.4); color: #FCA5A5; }
.rk-main { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.rk-workspace { flex: 1; display: flex; flex-direction: column; min-height: 0; height: calc(100vh - 56px); }
.rk-toolbar {
  border-bottom: 1px solid var(--rk-border); background: var(--rk-panel);
  padding: 10px 16px; display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
  font-size: 12px; flex-shrink: 0;
}
.rk-select, .rk-input {
  border-radius: 8px; background: #0F172A; border: 1px solid #334155;
  padding: 6px 10px; color: #E2E8F0; font-size: 12px; outline: none;
}
.rk-select:focus, .rk-input:focus { border-color: var(--rk-accent); }
.rk-check { display: inline-flex; align-items: center; gap: 6px; color: #CBD5E1; cursor: pointer; user-select: none; }
.rk-toolbar-right { margin-left: auto; display: flex; align-items: center; gap: 12px; }
.rk-error {
  background: rgba(69, 10, 10, 0.8); border-bottom: 1px solid #991B1B;
  padding: 8px 16px; font-size: 12px; color: #FECACA;
}
.rk-grid-3 { flex: 1; display: grid; grid-template-columns: 300px minmax(0, 1fr) 310px; min-height: 0; }
.rk-grid-2 { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr) 320px; min-height: 0; }
@media (max-width: 1024px) {
  .rk-grid-3, .rk-grid-2 { grid-template-columns: 1fr; overflow-y: auto; }
  .rk-workspace { height: auto; }
}
.rk-pane-left { border-right: 1px solid var(--rk-border); background: var(--rk-rail); overflow-y: auto; }
.rk-pane-right { border-left: 1px solid var(--rk-border); background: var(--rk-rail); overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 16px; }
.rk-stage-col { display: flex; flex-direction: column; min-height: 0; background: var(--rk-stage); }
.rk-chrome-bar {
  height: 40px; border-bottom: 1px solid var(--rk-border); background: var(--rk-panel);
  padding: 0 12px; display: flex; align-items: center; justify-content: space-between;
  gap: 8px; font-size: 12px; flex-shrink: 0;
}
.rk-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.rk-truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rk-stage-wrap {
  flex: 1; display: flex; align-items: center; justify-content: center;
  overflow: hidden; padding: 16px; position: relative; min-height: 360px;
}
.rk-player-frame {
  border-radius: 8px; overflow: hidden; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
  border: 1px solid #1E293B; background: #fff;
}
.rk-transport {
  border-top: 1px solid var(--rk-border); background: var(--rk-panel);
  padding: 12px 16px; display: flex; flex-direction: column; gap: 8px; flex-shrink: 0;
}
.rk-scrubber {
  position: relative; height: 20px; display: flex; align-items: center; cursor: pointer;
}
.rk-scrubber-track {
  width: 100%; height: 6px; border-radius: 999px; background: #1E293B; overflow: hidden;
}
.rk-scrubber-fill { height: 100%; background: var(--rk-accent); }
.rk-pin {
  position: absolute; top: 50%; transform: translate(-50%, -50%);
  width: 8px; height: 8px; border-radius: 999px; pointer-events: none;
}
.rk-pin-rage { background: #EF4444; }
.rk-pin-milestone { background: #34D399; }
.rk-pin-nav { background: #38BDF8; }
.rk-pin-click { background: rgba(252, 211, 77, 0.8); }
.rk-transport-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; font-size: 12px; }
.rk-segmented { display: inline-flex; align-items: center; border-radius: 8px; border: 1px solid #334155; overflow: hidden; }
.rk-segmented button {
  background: transparent; border: 0; color: var(--rk-muted); padding: 5px 9px;
  font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;
}
.rk-segmented button:hover { color: #fff; }
.rk-segmented button.rk-active { background: var(--rk-accent); color: #fff; }
.rk-list { list-style: none; margin: 0; padding: 0; }
.rk-list-item { border-bottom: 1px solid rgba(30, 41, 59, 0.7); }
.rk-session-btn {
  width: 100%; text-align: left; background: transparent; border: 0; border-left: 2px solid transparent;
  padding: 12px 14px; cursor: pointer; color: inherit; transition: background 120ms;
}
.rk-session-btn:hover { background: rgba(30, 41, 59, 0.45); }
.rk-session-btn.rk-active { background: var(--rk-accent-soft); border-left-color: var(--rk-accent); }
.rk-row-between { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.rk-meta-row { margin-top: 6px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.rk-badge {
  font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 5px;
  display: inline-flex; align-items: center; gap: 3px;
}
.rk-badge-slate { background: #1E293B; color: #CBD5E1; }
.rk-badge-sky { background: rgba(12, 74, 110, 0.6); color: #7DD3FC; border: 1px solid rgba(7, 89, 133, 0.6); }
.rk-badge-indigo { background: rgba(49, 46, 129, 0.6); color: #A5B4FC; border: 1px solid rgba(67, 56, 202, 0.6); }
.rk-badge-amber { background: rgba(120, 53, 15, 0.6); color: #FCD34D; border: 1px solid rgba(180, 83, 9, 0.6); }
.rk-badge-orange { background: rgba(124, 45, 18, 0.6); color: #FDBA74; border: 1px solid rgba(194, 65, 12, 0.6); }
.rk-badge-emerald { background: rgba(6, 78, 59, 0.6); color: #6EE7B7; border: 1px solid rgba(4, 120, 87, 0.6); }
.rk-badge-red { background: rgba(127, 29, 29, 0.7); color: #FCA5A5; }
.rk-card {
  border-radius: 10px; border: 1px solid #1E293B; background: var(--rk-card);
  padding: 12px; display: flex; flex-direction: column; gap: 8px; font-size: 12px;
}
.rk-kv-grid { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 5px 8px; font-size: 12px; }
.rk-kv-k { color: var(--rk-muted); }
.rk-kv-v { color: #E2E8F0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rk-timeline-btn {
  width: 100%; text-align: left; border-radius: 8px; border: 1px solid rgba(30, 41, 59, 0.9);
  background: var(--rk-card); padding: 8px 10px; cursor: pointer; color: inherit;
  transition: border-color 120ms;
}
.rk-timeline-btn:hover { border-color: #475569; }
.rk-heatmap-stage { overflow: auto; background: var(--rk-stage); padding: 24px; display: flex; justify-content: center; }
.rk-heatmap-frame {
  position: relative; border-radius: 12px; overflow: hidden;
  border: 1px solid #334155; box-shadow: 0 20px 50px rgba(0,0,0,0.55); background: #fff; flex-shrink: 0;
}
.rk-heatmap-canvas { position: absolute; inset: 0; pointer-events: none; }
.rk-bar-track { height: 6px; border-radius: 999px; background: #1E293B; overflow: hidden; }
.rk-bar-fill { height: 100%; background: var(--rk-accent); }
.rk-auth-gate { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; }
.rk-auth-card {
  max-width: 380px; width: 100%; border-radius: 16px; border: 1px solid #1E293B;
  background: var(--rk-card); padding: 24px; text-align: center; display: flex; flex-direction: column; gap: 14px;
}
/* Minimal rrweb replayer presentation rules */
.replayer-wrapper { position: relative; }
.replayer-wrapper > iframe { border: 0; background: #fff; }
.replayer-mouse { position: absolute; width: 16px; height: 16px; margin-left: -8px; margin-top: -8px; border-radius: 999px; background: rgba(91, 52, 230, 0.75); border: 2px solid #fff; pointer-events: none; transition: left 0.05s linear, top 0.05s linear; z-index: 20; }
.replayer-mouse.active { transform: scale(1.35); background: rgba(239, 68, 68, 0.85); }
.replayer-mouse-tail { position: absolute; top: 0; left: 0; pointer-events: none; z-index: 19; }
`;
