// "Signal from here" block in the Look Up panel and the signal chart on the
// satellite card. DOM only; text and geometry are in signal-model.js.
import { h, empty } from "./dom.js";
import { CAVEAT, LEGEND, MODEL_LINE, cardSignalModel, signalPanelModel } from "./signal-model.js";

/** Returns { el, set(now, bounds) }; set is called at 1 Hz with renderer.signalNow(). */
export function mountSignalPanel() {
  const headline = h("p", { class: "sig-head" });
  const fill = h("span", {});
  const meter = h("div", { class: "sig-meter", role: "meter", "aria-label": "Signal from here: empty at 10 deg up, full for a 550 km satellite straight overhead", "aria-valuemin": "0", "aria-valuemax": "100" }, fill);
  const detail = h("p", { class: "sig-detail" });
  const parts = h("p", { class: "muted sig-parts" });
  const el = h("section", { class: "signal", "aria-label": "Signal from here" },
    h("h3", {}, "Signal from here"),
    headline, meter, detail,
    h("details", {}, h("summary", {}, "What this means and how it is computed"),
      parts, h("p", { class: "muted" }, LEGEND), h("p", { class: "muted" }, MODEL_LINE), h("p", { class: "muted" }, CAVEAT)));
  let last = "";
  return {
    el,
    set(now, bounds) {
      const m = signalPanelModel(now, bounds);
      const key = JSON.stringify(m);
      if (key === last) return;
      last = key;
      el.hidden = !m.available && !m.text;
      headline.textContent = m.headline || m.text || "";
      detail.textContent = m.detail || "";
      parts.textContent = m.parts || "";
      const pct = Math.round((m.meter || 0) * 100);
      fill.style.width = `${pct}%`;
      meter.setAttribute("aria-valuenow", String(pct));
      meter.hidden = !m.detail;
    },
  };
}

/** Card block for one pass's signal, or null when there is nothing to draw. */
export function cardSignalBlock(sig, partial = false) {
  const m = cardSignalModel(sig, { partial });
  if (!m) return null;
  return h("figure", { class: "chart sig-chart" },
    h("svg:svg", { viewBox: `0 0 ${m.w} ${m.h}`, role: "img", "aria-label": m.label },
      h("svg:path", { d: m.path, fill: "none" }),
      h("svg:circle", { cx: m.best.x.toFixed(1), cy: m.best.y.toFixed(1), r: "3" })),
    h("figcaption", {}, m.text, h("br"), h("span", { class: "muted" }, `Path loss across ${partial ? "the rest of " : ""}this pass; higher on the chart = stronger. Model: 3GPP TR 38.811 via OpenNTN on NVIDIA Sionna.`)));
}
