// Campus Clash widget for Scriptable (iPhone). Get your own copy, with your
// key filled in, at campusclash.io/widget. Your key is private: don't share it.
const SITE = "__SITE__";
const KEY = "__KEY__";

const fm = FileManager.local();
const saved = fm.joinPath(fm.documentsDirectory(), "campus-clash-widget.json");

async function load() {
  try {
    const req = new Request(SITE + "/widget/data");
    req.headers = { Authorization: "Bearer " + KEY };
    req.timeoutInterval = 15;
    const text = await req.loadString();
    if (req.response.statusCode === 401) return { expired: true, leagues: [] };
    if (req.response.statusCode !== 200) throw new Error("HTTP " + req.response.statusCode);
    const data = JSON.parse(text);
    fm.writeString(saved, text);
    return data;
  } catch (e) {
    // No signal, or the site is down: show the last answer, marked as old.
    if (!fm.fileExists(saved)) return { offline: true, leagues: [] };
    return Object.assign(JSON.parse(fm.readString(saved)), { offline: true });
  }
}

function place(l) {
  if (l.rank == null) return "Not started";
  const n = l.rank, v = n % 100;
  const end = ["th", "st", "nd", "rd"][(v - 20) % 10] || ["th", "st", "nd", "rd"][v] || "th";
  return (l.tie ? "T-" : "") + n + end + " of " + l.of;
}

function when(g) {
  if (g.live) return "Live now";
  const d = new Date(g.startDate);
  // A game with no time yet is stored as midnight Eastern, so read its day there.
  const zone = g.startTimeTbd ? { timeZone: "America/New_York" } : {};
  const soon = d.getTime() - Date.now() < 6 * 24 * 60 * 60 * 1000;
  const day = d.toLocaleDateString("en-US", Object.assign(
    soon ? { weekday: "short" } : { month: "short", day: "numeric" }, zone));
  return day + " " + (g.startTimeTbd ? "TBD"
    : d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }));
}

function line(stack, text, font, color) {
  const t = stack.addText(text);
  t.font = font;
  t.textColor = new Color(color);
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.7;
}

function build(data) {
  const w = new ListWidget();
  w.backgroundColor = new Color("#101322");
  w.setPadding(12, 14, 12, 14);
  w.url = SITE + "/standings";
  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);

  if (!data.leagues.length) {
    line(w, "Campus Clash", Font.boldSystemFont(14), "#ffffff");
    w.addSpacer(4);
    const t = w.addText(data.expired ? "Key expired. Get a new script at campusclash.io/widget"
      : data.offline ? "Can't reach the site" : "No teams this season");
    t.font = Font.systemFont(12);
    t.textColor = new Color("#a4a9c2");
    return w;
  }

  data.leagues.forEach((l, i) => {
    if (i) w.addSpacer(8);
    line(w, (l.sport === "basketball" ? "🏀 " : "🏈 ") + l.league, Font.semiboldSystemFont(11), "#a4a9c2");
    line(w, place(l) + " · " + l.points + " pts", Font.boldSystemFont(15), "#ffffff");
    line(w, l.next
      ? l.next.team + (l.next.at ? " at " : " vs ") + l.next.opponent + " · " + when(l.next)
      : "No games scheduled", Font.systemFont(11), l.next && l.next.live ? "#ff8080" : "#a4a9c2");
  });
  if (data.offline) {
    w.addSpacer(4);
    line(w, "Offline, showing last update", Font.systemFont(9), "#767d9c");
  }
  return w;
}

const widget = build(await load());
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
