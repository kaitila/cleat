// A plugin's timeline in the dock (D0060, docs/plugins.md): an hour axis with a bar per event, the
// ones that overlap side by side, all-day ones above, and a line at now. A press on an event grows
// its own bar into its details. The layout is pure (layoutTimeline), in hours from the timeline's
// start; dock.css turns hours into pixels (--hour). Everything a plugin gives is set as text.

const HOUR = 3_600_000;
/** The hours always shown, of a whole day: an empty morning or evening outside them is left out. */
export const DAY_FROM = 8;
export const DAY_TO = 18;
/** A shorter event is laid out, and drawn, as this long (hours), so its title fits. */
export const LEAST = 0.5;
/** A bar shorter than this (hours) has its title and its time on one line. */
export const ONE_LINE = 0.8;
/** A bar shorter than this (hours) has no room for its detail: opened, it has. */
export const NO_DETAIL = 1.25;
/** How much of the day before now is in sight when the tab opens (hours). */
export const BEFORE_NOW = 1;

/**
 * Where everything goes, in hours from the timeline's start: the hours shown (`from` to `to`), each
 * timed event's top, length, column and how many columns its group has, and the all-day events.
 * Events that overlap, directly or through others, are a group: each takes the first free column.
 */
export function layoutTimeline(timeline, now = Date.now()) {
  const zero = Date.parse(timeline.start);
  const length = (Date.parse(timeline.end) - zero) / HOUR;
  const allDay = timeline.events.filter((e) => e.allDay);
  const bars = [];
  for (const event of timeline.events) {
    if (event.allDay) continue;
    const start = (Date.parse(event.start) - zero) / HOUR;
    const end = (Date.parse(event.end) - zero) / HOUR;
    // Outside the timeline altogether. One with no length, at its very start, is in it.
    if (start >= length || end < 0 || (end === 0 && start < 0)) continue;
    const at = Math.max(0, Math.min(start, length - LEAST));
    bars.push({ event, at, span: Math.max(LEAST, Math.min(end, length) - at), column: 0, columns: 1 });
  }
  bars.sort((a, b) => a.at - b.at || b.span - a.span);
  let group = [];
  let ends = [];
  const close = () => {
    for (const bar of group) bar.columns = ends.length;
    group = [];
    ends = [];
  };
  for (const bar of bars) {
    if (group.length && ends.every((end) => end <= bar.at)) close();
    const free = ends.findIndex((end) => end <= bar.at);
    bar.column = free === -1 ? ends.length : free;
    ends[bar.column] = bar.at + bar.span;
    group.push(bar);
  }
  close();
  const at = nowAt(timeline, now);
  const shown = [...bars.map((b) => b.at), ...(at === null ? [] : [at])];
  const until = [...bars.map((b) => b.at + b.span), ...(at === null ? [] : [at])];
  const from = Math.max(0, Math.floor(Math.min(DAY_FROM, length - 1, ...shown)));
  const to = Math.min(length, Math.ceil(Math.max(DAY_TO, ...until)));
  return { from: length <= DAY_TO - DAY_FROM ? 0 : from, to, bars, allDay };
}

/** Now, in hours from the timeline's start; null when it is another day's. */
export function nowAt(timeline, now = Date.now()) {
  const at = (now - Date.parse(timeline.start)) / HOUR;
  return at >= 0 && now < Date.parse(timeline.end) ? at : null;
}

/** Whether an event is over, on now, or still to come. An all-day one is neither over nor on while its day lasts. */
export function whenIs(event, now = Date.now()) {
  if (Date.parse(event.end) <= now) return "past";
  return Date.parse(event.start) <= now && !event.allDay ? "now" : "next";
}

/** An instant as the hours and minutes of a zone (the page's own when there is none, or it is unknown here). */
export function clockIn(ms, timeZone) {
  const options = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  try {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone }).format(ms);
  } catch {
    return new Intl.DateTimeFormat("en-GB", options).format(ms);
  }
}

/** An event's time: the plugin's words, else its start and end. */
export function timeOf(event, timeZone) {
  if (event.meta) return event.meta;
  if (event.allDay) return "All day";
  return `${clockIn(Date.parse(event.start), timeZone)}–${clockIn(Date.parse(event.end), timeZone)}`;
}

/**
 * Draws timelines into `el` (made here). `safeUrl` checks a link before it becomes one, `onTask`
 * starts a session. `scroller` is the box it scrolls in.
 */
export function timelineView(doc, scroller, { safeUrl, onTask }) {
  const h = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const el = h("div", "timeline");
  let timeline = null;
  /** The open event's id, or null. */
  let open = null;
  /** Each event's element, its button and, once opened, its details. */
  const items = new Map();
  let line = null;
  let from = 0;
  let to = 0;

  function details(event) {
    const box = h("div", "event-details");
    box.id = `event-details-${[...items.keys()].indexOf(event.id)}`;
    if (event.fields?.length) {
      const list = h("dl", "event-fields small");
      for (const f of event.fields) list.append(h("dt", "muted", f.label), h("dd", "", f.text));
      box.append(list);
    }
    if (event.people?.length) {
      box.append(h("p", "event-label muted small", event.people.length === 1 ? "1 participant" : `${event.people.length} participants`));
      const list = h("ul", "event-people small");
      for (const p of event.people) {
        const person = h("li", "event-person");
        const dot = h("span", "dot plugin-dot");
        if (p.tone) dot.dataset.tone = p.tone;
        person.append(dot, h("span", "event-name", p.name));
        if (p.detail) person.append(h("span", "event-answer muted", p.detail));
        list.append(person);
      }
      box.append(list);
    }
    if (event.text) box.append(h("p", "event-text small", event.text));
    const actions = h("div", "event-actions");
    for (const l of event.links ?? []) {
      const url = safeUrl(l.url);
      if (!url) continue;
      const a = h("a", "button small", l.label);
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      actions.append(a);
    }
    if (event.task) {
      const ask = h("button", "quiet small", "Ask");
      ask.type = "button";
      ask.title = "Start a session on this";
      ask.addEventListener("click", () => onTask(event.task));
      actions.append(ask);
    }
    if (actions.children.length) box.append(actions);
    return box;
  }

  /** Opens one event (the one open before closes), or closes it (null). */
  function setOpen(id) {
    open = id !== null && items.has(id) ? id : null;
    for (const [key, item] of items) {
      const on = key === open;
      item.button.setAttribute("aria-expanded", String(on));
      item.el.toggleAttribute("data-open", on);
      if (on && !item.details) {
        item.details = details(item.event);
        item.el.append(item.details);
        item.button.setAttribute("aria-controls", item.details.id);
      }
      if (item.details) item.details.hidden = !on;
    }
  }

  function eventEl(event, oneLine) {
    const item = h("div", "event");
    if (event.tone) item.dataset.tone = event.tone;
    item.toggleAttribute("data-line", oneLine);
    const button = h("button", "event-bar");
    button.type = "button";
    button.setAttribute("aria-expanded", "false");
    button.append(h("span", "event-title", event.title), h("span", "event-time", timeOf(event, timeline.timeZone)));
    if (event.detail) button.append(h("span", "event-detail", event.detail));
    button.addEventListener("click", () => {
      setOpen(open === event.id ? null : event.id);
      if (open) item.scrollIntoView({ block: "nearest" });
    });
    item.append(button);
    items.set(event.id, { event, el: item, button, details: null });
    return item;
  }

  /** The line at now, and which events are over or on. */
  function tick(now = Date.now()) {
    if (!timeline) return;
    for (const item of items.values()) item.el.dataset.when = whenIs(item.event, now);
    if (!line) return;
    const at = nowAt(timeline, now);
    // Past the last hour drawn: the next draw (a new view, the tab shown again) has room for it.
    line.hidden = at === null || at > to;
    if (at !== null) line.style.setProperty("--at", String(at - from));
  }

  /** Draws a timeline, or nothing (null). The event that was open, and the focus, stay where they were. */
  function draw(next, now = Date.now()) {
    const focused = [...items].find(([, item]) => item.button === doc.activeElement)?.[0] ?? null;
    const kept = open;
    timeline = next;
    items.clear();
    line = null;
    el.replaceChildren();
    el.hidden = !next;
    if (!next) {
      open = null;
      return;
    }
    if (next.title) el.append(h("h3", "plugin-section-title muted small", next.title));
    const layout = layoutTimeline(next, now);
    ({ from, to } = layout);
    if (layout.allDay.length) {
      const top = h("div", "timeline-all-day");
      for (const event of layout.allDay) top.append(eventEl(event, true));
      el.append(top);
    }
    if (!layout.bars.length && !layout.allDay.length && next.empty) el.append(h("p", "plugin-empty muted small", next.empty));
    const grid = h("div", "timeline-grid");
    grid.style.setProperty("--hours", String(to - from));
    const zero = Date.parse(next.start);
    for (let hour = Math.ceil(from); hour <= to; hour++) {
      const mark = h("div", "timeline-hour");
      mark.style.setProperty("--at", String(hour - from));
      mark.append(h("time", "timeline-label muted", clockIn(zero + hour * HOUR, next.timeZone)));
      grid.append(mark);
    }
    const bars = h("div", "timeline-bars");
    for (const bar of layout.bars) {
      const item = eventEl(bar.event, bar.span < ONE_LINE);
      item.toggleAttribute("data-short", bar.span < NO_DETAIL);
      item.style.setProperty("--at", String(bar.at - from));
      item.style.setProperty("--span", String(bar.span));
      item.style.setProperty("--column", String(bar.column));
      item.style.setProperty("--columns", String(bar.columns));
      bars.append(item);
    }
    line = h("div", "timeline-now");
    line.setAttribute("aria-hidden", "true");
    grid.append(line, bars);
    el.append(grid);
    setOpen(kept);
    if (focused !== null) items.get(focused)?.button.focus({ preventScroll: true });
    tick(now);
  }

  return {
    el,
    draw,
    tick,
    /** Scrolls to a little before now (the top, on another day), unless an event is open. */
    toNow() {
      if (!timeline || !line || open !== null) return;
      if (line.hidden) {
        scroller.scrollTop = 0;
        return;
      }
      const box = scroller.getBoundingClientRect();
      // The panel may still be springing in, a little smaller than it is: scrolling is in its own pixels.
      const scale = scroller.offsetHeight ? box.height / scroller.offsetHeight || 1 : 1;
      const hour = line.parentElement.offsetHeight / Math.max(1, to - from);
      scroller.scrollTop += (line.getBoundingClientRect().top - box.top) / scale - BEFORE_NOW * hour;
    },
    /** Closes the open event, its bar keeping the keyboard. False when none was open. */
    close() {
      if (open === null) return false;
      const { button } = items.get(open);
      setOpen(null);
      button.focus({ preventScroll: true });
      return true;
    },
  };
}
