// Campus Clash widget for Scriptable (iPhone). Get your own copy, with your
// key filled in, at campusclash.io/widget. Your key is private: don't share it.
const SITE = "__SITE__";
const KEY = "__KEY__";

// Shows the one thing that matters most right now:
//   1. a Captain not picked, locking within a day   2. a team playing now
//   3. a Captain not picked, locking later          4. today's games, or the next one
// The medium size adds the games after that on the right.

const HOUR = 60 * 60 * 1000;
const COLOR = { bg: "#101322", text: "#f4f6fb", muted: "#a4a9c2", live: "#22c37a", alert: "#e0b341",
  basketball: "#f0833f", football: "#ed5858" };

const fm = FileManager.local();
const saved = fm.joinPath(fm.documentsDirectory(), "campus-clash-widget.json");
const now = Date.now();

async function load() {
  try {
    const req = new Request(SITE + "/widget/data");
    req.headers = { Authorization: "Bearer " + KEY };
    req.timeoutInterval = 15;
    const text = await req.loadString();
    if (req.response.statusCode === 401) return { problem: ["Key expired", "campusclash.io/widget"] };
    if (req.response.statusCode !== 200) throw new Error("HTTP " + req.response.statusCode);
    const data = Object.assign(JSON.parse(text), { at: now });
    fm.writeString(saved, JSON.stringify(data));
    return data;
  } catch (e) {
    // No signal, or the site is down: use the last answer.
    const old = fm.fileExists(saved) ? JSON.parse(fm.readString(saved)) : null;
    return old && old.now ? old : { problem: ["Can't connect", "Trying again soon"] };
  }
}

// ---- what to show ----

// Drops what an old answer can no longer be right about.
function current(data) {
  const c = data.now.captain;
  return {
    captain: c && new Date(c.lockAt).getTime() > now ? c : null,
    games: data.now.games.filter(g => g.live ? now - data.at < 3 * HOUR
      : g.startTimeTbd ? now - new Date(g.startDate) < 24 * HOUR : new Date(g.startDate).getTime() > now)
  };
}

function choose(n, medium) {
  const lockIn = n.captain ? new Date(n.captain.lockAt).getTime() - now : Infinity;
  const first = n.games[0];
  if (n.captain && (lockIn < 24 * HOUR || !(first && first.live))) return { kind: "captain", rest: n.games };
  if (!first) return { kind: "none", rest: [] };
  if (first.live) return { kind: "live", game: first, rest: n.games.slice(1) };
  const today = n.games.filter(g => dayOf(g) === "Today");
  if (!medium && today.length > 1 && (first.startTimeTbd || new Date(first.startDate) - now > 2 * HOUR)) return { kind: "today", rest: today };
  return { kind: "next", game: first, rest: n.games.slice(1) };
}

// ---- dates ----

// A game with no time yet is stored as midnight Eastern, so read its day there.
const zone = (tbd) => tbd ? { timeZone: "America/New_York" } : {};
const day = (ms, opts, tbd) => new Date(ms).toLocaleDateString("en-US", Object.assign(opts, zone(tbd)));
const FULL = () => ({ year: "numeric", month: "numeric", day: "numeric" });

function dayName(iso, tbd) {
  const ms = new Date(iso).getTime();
  if (day(ms, FULL(), tbd) === day(now, FULL())) return "Today";
  return ms - now < 6 * 24 * HOUR ? day(ms, { weekday: "short" }, tbd) : day(ms, { month: "short", day: "numeric" }, tbd);
}
const dayOf = (g) => dayName(g.startDate, g.startTimeTbd);
const clock = (t) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ");
const when = (iso, tbd) => dayName(iso, tbd) + (tbd ? ", time TBD" : " " + clock(iso));

function period(g) {
  const p = g.period, nth = ["", "1st", "2nd", "3rd", "4th"];
  const last = g.sport === "basketball" ? 2 : 4;
  if (p == null || p < 1) return "Live";
  if (p > last) return (p - last > 1 ? p - last : "") + "OT";
  return nth[p] + (last === 2 ? " half" : " quarter");
}

// ---- drawing: the app's font, as outlines, since iOS lends widgets only its own ----

const FONT = __FONT__;

const letters = (text) => Array.from(String(text).replace(/ʻ/g, "’"))
  .map(c => FONT[400][c] ? c : c.normalize("NFD")[0]).filter(c => FONT[400][c]);
const widthOf = (text, size, weight) => letters(text).reduce((sum, c) => sum + FONT[weight][c][0], 0) * size / 1000;

// `x` is the left edge, the middle or the right edge, by `align`; `y` is the
// baseline. Shrinks to fit `max`, but never under 11 points.
function write(ctx, text, x, y, o) {
  const wide = widthOf(text, o.size, o.weight);
  const size = wide > o.max ? Math.max(11, o.size * o.max / wide) : o.size;
  let pen = x - widthOf(text, size, o.weight) * ({ middle: 0.5, end: 1 }[o.align] || 0);
  const path = new Path();
  for (const c of letters(text)) {
    const [advance, d] = FONT[o.weight][c];
    for (const step of d.match(/[A-Z][^A-Z]*/g) || []) {
      const n = (step.slice(1).match(/-?\d+/g) || []).map(Number);
      const pt = (i) => new Point(pen + n[i] * size / 1000, y + n[i + 1] * size / 1000);
      if (step[0] === "M") path.move(pt(0));
      else if (step[0] === "L") path.addLine(pt(0));
      else if (step[0] === "Q") path.addQuadCurve(pt(2), pt(0));
      else if (step[0] === "C") path.addCurve(pt(4), pt(0), pt(2));
      else path.closeSubpath();
    }
    pen += advance * size / 1000;
  }
  ctx.addPath(path);
  ctx.setFillColor(new Color(o.color));
  ctx.fillPath();
}

// Team logos are kept on the phone, so a refresh is one small request.
async function logo(url) {
  if (!url) return null;
  const file = fm.joinPath(fm.cacheDirectory(), "campus-clash-" + url.replace(/[^a-z0-9]+/gi, "-"));
  try {
    if (fm.fileExists(file)) return fm.readImage(file);
    const req = new Request(url);
    req.timeoutInterval = 10;
    const image = await req.loadImage();
    fm.writeImage(file, image);
    return image;
  } catch (e) { return null; }
}

async function drawLogo(ctx, team, x, y, size) {
  const image = await logo(team.logo);
  if (!image) {
    return write(ctx, team.short, x + size / 2, y + size / 2 + 5, { size: 15, weight: 600, color: COLOR.text, max: size, align: "middle" });
  }
  const k = size / Math.max(image.size.width, image.size.height);
  const w = image.size.width * k, h = image.size.height * k;
  ctx.drawImageInRect(image, new Rect(x + (size - w) / 2, y + (size - h) / 2, w, h));
}

// A small outlined ball saying which sport a game is, drawn on a 24-point grid.
function drawBall(ctx, sport, x, y, size) {
  const k = size / 24, path = new Path();
  // The football is tilted; the basketball's seams are not.
  const turn = sport === "basketball" ? 0 : -35 * Math.PI / 180;
  const pt = (a, b) => new Point(x + k * (12 + (a - 12) * Math.cos(turn) - (b - 12) * Math.sin(turn)),
    y + k * (12 + (a - 12) * Math.sin(turn) + (b - 12) * Math.cos(turn)));
  const line = (a, b, c, d) => { path.move(pt(a, b)); path.addLine(pt(c, d)); };
  const curve = (a, b, c, d, e, f, g, h) => { path.move(pt(a, b)); path.addCurve(pt(g, h), pt(c, d), pt(e, f)); };
  if (sport === "basketball") {
    path.addEllipse(new Rect(x + 2 * k, y + 2 * k, 20 * k, 20 * k));
    line(12, 2, 12, 22);
    line(2, 12, 22, 12);
    curve(5, 5, 9.5, 9, 9.5, 15, 5, 19);
    curve(19, 5, 14.5, 9, 14.5, 15, 19, 19);
  } else {
    curve(1, 12, 5, 4.5, 19, 4.5, 23, 12);
    curve(1, 12, 5, 19.5, 19, 19.5, 23, 12);
    line(8, 12, 16, 12);
    line(10, 10.2, 10, 13.8);
    line(14, 10.2, 14, 13.8);
  }
  ctx.addPath(path);
  ctx.setStrokeColor(new Color(COLOR[sport]));
  ctx.setLineWidth(2 * k);
  ctx.strokePath();
}

function canvas(w, h) {
  const ctx = new DrawContext();
  ctx.size = new Size(w, h);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  return ctx;
}

// The second line is left out when a countdown goes there (showMain).
const twoLines = (ctx, w, h, a, b, color) => {
  write(ctx, a, 0, h - 27, { size: 15, weight: 600, color: COLOR.text, max: w });
  if (b) write(ctx, b, 0, h - 5, { size: 14, weight: 400, color, max: w });
};

const COUNT_HEIGHT = 20;
// Someone in one sport only does not need telling which it is.
const bothSports = (data) => new Set(data.leagues.map(l => l.sport)).size > 1;
const scored = (g) => g.mine.points != null && g.opponent.points != null;

// What the main panel counts down to, within a day. Further off, it names the day.
function countdown(pick, n) {
  const c = pick.kind === "captain" ? { words: "Locks in", to: n.captain.lockAt, color: COLOR.alert }
    : pick.kind === "next" && !pick.game.startTimeTbd ? { words: "Starts in", to: pick.game.startDate, color: COLOR.muted } : null;
  return c && new Date(c.to).getTime() - now < 24 * HOUR ? c : null;
}

async function drawMain(pick, n, data, w, h, counting) {
  const ctx = canvas(w, counting ? h - COUNT_HEIGHT : h), g = pick.game;
  const corner = (sport) => { if (bothSports(data)) drawBall(ctx, sport, w - 20, 0, 20); };
  if (pick.kind === "captain") {
    // An empty spot where the Captain's logo would be.
    const r = 30;
    ctx.setStrokeColor(new Color(COLOR.alert));
    ctx.setLineWidth(2.5);
    for (let i = 0; i < 16; i++) {
      const p = new Path(), at = (t) => new Point(r + 2 + r * Math.cos(t), r + 2 + r * Math.sin(t));
      const from = i * Math.PI / 8;
      p.move(at(from)); p.addLine(at(from + 0.1)); p.addLine(at(from + 0.2));
      ctx.addPath(p);
      ctx.strokePath();
    }
    corner(n.captain.sport);
    twoLines(ctx, w, h, "No Captain yet", counting ? null : "Locks " + when(n.captain.lockAt), COLOR.alert);
  } else if (pick.kind === "live") {
    const size = Math.min(60, (w - 16) / 2), left = size / 2 + 2, right = w - left;
    await drawLogo(ctx, g.mine, left - size / 2, 0, size);
    await drawLogo(ctx, g.opponent, right - size / 2, 0, size);
    [[g.mine, g.opponent, left], [g.opponent, g.mine, right]].forEach(([t, other, x]) => {
      const behind = scored(g) && t.points < other.points;
      write(ctx, scored(g) ? t.points : t.short, x, size + 34, { size: scored(g) ? 30 : 15, weight: 600,
        color: behind ? COLOR.muted : COLOR.text, max: size, align: "middle" });
    });
    // Scores wait for iOS to refresh the widget, so say when this one is from.
    // The logos fill the corner, so the ball goes beside this line.
    const text = period(g) + ", " + clock(data.at), ball = bothSports(data) ? 19 : 0;
    const wide = Math.min(widthOf(text, 13, 400), w - ball), x = (w - wide - ball) / 2;
    if (ball) drawBall(ctx, g.sport, x, h - 17, 14);
    write(ctx, text, x + ball, h - 5, { size: 13, weight: 400, color: COLOR.live, max: w - ball });
  } else if (pick.kind === "next") {
    await drawLogo(ctx, g.mine, 0, 0, Math.min(72, h - 58));
    corner(g.sport);
    const line = (k) => g.mine[k] + (g.at ? " at " : " vs ") + g.opponent[k];
    twoLines(ctx, w, h, widthOf(line("name"), 12, 600) > w ? line("short") : line("name"),
      counting ? null : when(g.startDate, g.startTimeTbd), COLOR.muted);
  } else {
    twoLines(ctx, w, h, "No games coming up", "Check back soon", COLOR.muted);
  }
  return ctx.getImage();
}

async function drawList(games, w, h, balls) {
  const ctx = canvas(w, h), size = Math.min(38, (h - 16) / 3), step = (h - size) / 2;
  for (let i = 0; i < Math.min(3, games.length); i++) {
    const g = games[i], y = i * step;
    await drawLogo(ctx, g.mine, 0, y, size);
    if (balls) drawBall(ctx, g.sport, size + 7, y + size / 2 - 7, 14);
    const today = dayOf(g) === "Today";
    const text = g.live ? (scored(g) ? g.mine.points + "–" + g.opponent.points : "Live")
      : today ? (g.startTimeTbd ? "TBD" : clock(g.startDate)) : dayOf(g);
    write(ctx, text, w, y + size / 2 + 6, { size: 17, weight: 600, max: w - size - (balls ? 27 : 10), align: "end",
      color: g.live ? COLOR.live : today ? COLOR.text : COLOR.muted });
  }
  return ctx.getImage();
}

// Apple's widget sizes, in points, by iPhone screen.
function sizes() {
  const s = Device.screenSize(), wide = Math.min(s.width, s.height), tall = Math.max(s.width, s.height);
  if (wide >= 414) return { side: tall < 800 ? 157 : 169, wide: tall < 800 ? 348 : 360 };
  if (wide >= 390) return { side: 158, wide: 338 };
  return tall < 800 ? { side: 148, wide: 321 } : { side: 155, wide: 329 };
}

function show(stack, image, w, h) {
  const i = stack.addImage(image);
  i.imageSize = new Size(w, h);
}

// The main panel. Only iOS's own text can tick between refreshes, so the
// countdown is in the iPhone's font and the rest is drawn in the app's.
async function showMain(parent, pick, n, data, w, h) {
  const c = countdown(pick, n);
  const image = await drawMain(pick, n, data, w, h, !!c);
  if (!c) return show(parent, image, w, h);
  const panel = parent.addStack();
  panel.layoutVertically();
  panel.size = new Size(w, h);
  show(panel, image, w, h - COUNT_HEIGHT);
  const line = panel.addStack();
  line.size = new Size(w, COUNT_HEIGHT);
  line.centerAlignContent();
  const wide = Math.ceil(widthOf(c.words, 14, 400)) + 4, ctx = canvas(wide, COUNT_HEIGHT);
  write(ctx, c.words, 0, 15, { size: 14, weight: 400, color: c.color, max: wide });
  show(line, ctx.getImage(), wide, COUNT_HEIGHT);
  const timer = line.addDate(new Date(c.to));
  timer.applyTimerStyle();
  timer.font = Font.systemFont(14);
  timer.textColor = new Color(c.color);
  timer.lineLimit = 1;
  timer.leftAlignText();
}

async function build(data, medium) {
  const w = new ListWidget();
  w.backgroundColor = new Color(COLOR.bg);
  w.setPadding(16, 16, 16, 16);
  w.url = SITE + "/standings";
  w.refreshAfterDate = new Date(now + 15 * 60 * 1000);
  const size = sizes(), h = size.side - 32, main = size.side - 32;

  if (data.problem) {
    const ctx = canvas(main, h);
    twoLines(ctx, main, h, data.problem[0], data.problem[1], COLOR.muted);
    show(w, ctx.getImage(), main, h);
    w.url = SITE + "/widget";
    return w;
  }

  const n = current(data), pick = choose(n, medium);
  const tap = pick.kind === "captain" ? n.captain : pick.game || pick.rest[0];
  w.url = SITE + (tap ? tap.path : "/scoreboard");
  if (pick.kind === "live") w.refreshAfterDate = new Date(now + 5 * 60 * 1000);

  // A timer that reaches zero starts counting up, so ask for a refresh then.
  const c = countdown(pick, n);
  if (c) w.refreshAfterDate = new Date(Math.min(now + 15 * 60 * 1000, new Date(c.to).getTime()));

  if (!medium) {
    if (pick.kind === "today") show(w, await drawList(pick.rest, main, h, bothSports(data)), main, h);
    else await showMain(w, pick, n, data, main, h);
    return w;
  }
  const row = w.addStack();
  row.layoutHorizontally();
  await showMain(row, pick, n, data, main, h);
  const rest = size.wide - 32 - main - 28;
  row.addSpacer(28);
  show(row, await drawList(pick.rest, rest, h, bothSports(data)), rest, h);
  return w;
}

const medium = config.widgetFamily !== "small";
const widget = await build(await load(), medium);
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
