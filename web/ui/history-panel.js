// The "Line over time" block inside The Line panel. DOM only; data logic is in history-model.js.
import { h, link, empty } from "./dom.js";
import { historyModel } from "./history-model.js";
import { API_BASE, fetchHistory } from "../live/history-source.js";

const REPO_INFRA = "https://github.com/tarang-tj/overhead/tree/main/infra";

function spark(points, cls, title, range) {
  if (!points) return null;
  return h("figure", { class: "chart" },
    h("svg:svg", { class: `spark ${cls}`, viewBox: "0 0 240 40", role: "img", "aria-label": `${title}, ${range}` },
      h("svg:polyline", { points, fill: "none" })),
    h("figcaption", {}, `${title}, ${range}`));
}

function block(c) {
  return h("section", { class: `history-col ${c.key}`, "aria-label": `${c.label} history` },
    h("h4", {}, c.label),
    h("p", { class: "muted" }, c.since),
    c.latest ? h("p", {}, c.latest) : null,
    c.count < 2 ? h("p", { class: "muted" }, "A trend line appears after the second snapshot.") : null,
    spark(c.raising, "spark-raising", "Raising (work in progress)", c.range),
    spark(c.inOrbit, "spark-orbit", "In orbit", c.range),
    c.events.length
      ? h("ul", { class: "events", "aria-label": `${c.label} recent line events` }, c.events.map((t) => h("li", {}, t)))
      : h("p", { class: "muted" }, "No line events yet: the first run is the baseline."));
}

/** Renders a placeholder at once, then fills it when the backend answers (or says it is unavailable). */
export function mountHistory(el, { fetchImpl } = {}) {
  empty(el).append(h("h3", {}, "The line over time"), h("p", { class: "muted" }, "Loading history from the AWS backend..."));
  return fetchHistory({ fetchImpl }).then((data) => {
    const m = historyModel(data);
    empty(el).append(h("h3", {}, "The line over time"));
    if (!m) {
      el.append(h("p", { class: "empty" }, "History is unavailable right now. The live view above does not depend on it."));
      return;
    }
    el.append(h("div", { class: "line-cols" }, m.map(block)),
      h("footer", { class: "sources" }, "Recorded by a scheduled AWS Lambda into DynamoDB, served from ",
        link(`${API_BASE}/v1/health`, "the history API"), ". ", link(REPO_INFRA, "How it works")));
  });
}
