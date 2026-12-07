/* SDViz: tiny interactive diagram engine for the system design notes.
   Usage in a page:
     <div class="viz" data-viz="flow"><script type="application/json">{ ...options... }</script></div>
   Widgets: flow, sequence, calc, bars, tabs. Custom ones: SDViz.register(name, function(root, opts, api){...}) */
(function () {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";
  var REDUCE = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var uid = 0;
  var registry = {};
  var TONES = {
    brand: ["var(--brand)", "var(--brand-soft)", "var(--brand-ink)"],
    green: ["var(--green)", "var(--green-soft)", "var(--green)"],
    amber: ["var(--amber)", "var(--amber-soft)", "var(--amber)"],
    red: ["var(--red)", "var(--red-soft)", "var(--red)"],
    blue: ["var(--blue)", "var(--blue-soft)", "var(--blue)"],
    muted: ["var(--muted)", "var(--code)", "var(--ink)"],
    ink: ["var(--ink)", "var(--paper)", "var(--ink)"]
  };

  /* ---------- helpers ---------- */
  function tone(t) { return TONES[t] || TONES.brand; }
  function applyTone(elm, t) {
    var c = tone(t);
    elm.style.setProperty("--s", c[0]);
    elm.style.setProperty("--f", c[1]);
    elm.style.setProperty("--t", c[2]);
  }
  function s(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    if (attrs) for (var k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function h(tag, cls, parent, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    if (parent) parent.appendChild(e);
    return e;
  }
  function setText(t, str, x) {
    while (t.firstChild) t.removeChild(t.firstChild);
    if (str == null || str === "") return;
    var lines = String(str).split("\n");
    if (lines.length === 1) { t.textContent = lines[0]; return; }
    lines.forEach(function (l, i) {
      var ts = s("tspan", { x: x || 0, dy: i === 0 ? (-(lines.length - 1) * 0.6) + "em" : "1.2em" }, t);
      ts.textContent = l;
    });
  }
  function text(parent, x, y, str, attrs) {
    var a = { x: x, y: y, "text-anchor": "middle", "dominant-baseline": "middle" };
    for (var k in attrs || {}) a[k] = attrs[k];
    var t = s("text", a, parent);
    setText(t, str, x);
    return t;
  }
  function ease(p) { return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; }
  function animate(dur, frame, done) {
    if (REDUCE || dur <= 0) { frame(1); if (done) done(); return { cancel: function () {} }; }
    var start = null, raf, dead = false, fin = false, t0 = Date.now();
    function finish() { if (fin || dead) return; fin = true; cancelAnimationFrame(raf); clearTimeout(fb); frame(1); if (done) done(); }
    function f(ts) {
      if (dead || fin) return;
      if (start == null) start = ts;
      var p = Math.min(1, Math.max((ts - start), Date.now() - t0) / dur);
      if (p >= 1) { finish(); return; }
      frame(ease(p));
      raf = requestAnimationFrame(f);
    }
    raf = requestAnimationFrame(f);
    // safety net: finish on time even if animation frames are throttled
    var fb = setTimeout(finish, dur + 80);
    return { cancel: function () { dead = true; cancelAnimationFrame(raf); clearTimeout(fb); } };
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function merge(dst, src) { for (var k in src) { if (src[k] && typeof src[k] === "object" && !Array.isArray(src[k])) { dst[k] = dst[k] || {}; merge(dst[k], src[k]); } else dst[k] = src[k]; } return dst; }
  function along(pts, t) {
    var L = [0], tot = 0, i;
    for (i = 1; i < pts.length; i++) { tot += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); L.push(tot); }
    if (tot === 0) return pts[0];
    var d = t * tot;
    for (i = 1; i < pts.length; i++) {
      if (d <= L[i]) {
        var seg = L[i] - L[i - 1] || 1, r = (d - L[i - 1]) / seg;
        return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * r, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * r };
      }
    }
    return pts[pts.length - 1];
  }
  function pathD(pts) { return pts.map(function (p, i) { return (i ? "L" : "M") + p.x.toFixed(1) + "," + p.y.toFixed(1); }).join(" "); }

  /* ---------- frame (header, stage, caption, controls) ---------- */
  function frame(root, o, kind) {
    root.classList.add("vz", "vz-" + kind);
    var head = h("div", "vz-head", root);
    h("span", "vz-title", head, (o.title ? o.title : "Interactive"));
    if (o.hint !== false) h("span", "vz-hint", head, o.hint || (kind === "calc" ? "Drag the sliders" : kind === "bars" ? "Click replay or switch the scale" : "Play, pause or step through"));
    return head;
  }

  /* ---------- player ---------- */
  function createPlayer(root, cfg) {
    var ctx = cfg.ctx;
    var bar = h("div", "vz-controls", root);
    var bPlay = h("button", "vz-btn vz-primary", bar, "▶ Play");
    var bStep = h("button", "vz-btn", bar, "Step ›");
    var bReset = h("button", "vz-btn", bar, "↺ Reset");
    var dots = h("div", "vz-dots", bar);
    var sp = h("select", "vz-speed", bar, '<option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option>');
    sp.setAttribute("aria-label", "Animation speed");
    var n = cfg.count, cur = -1, playing = false, timer = null, tok = 0, userPaused = false, io = null;
    var dotEls = [];
    for (var i = 0; i < n; i++) (function (j) {
      var d = h("button", "vz-dot", dots);
      d.title = "Step " + (j + 1);
      d.setAttribute("aria-label", "Go to step " + (j + 1));
      d.onclick = function () { userPaused = true; pause(); go(j); };
      dotEls.push(d);
    })(i);
    function setDots() { dotEls.forEach(function (d, j) { d.classList.toggle("on", j === cur); d.classList.toggle("past", j < cur); }); }
    function go(i) {
      tok++; var my = tok;
      clearTimeout(timer);
      cur = i; setDots();
      if (cfg.captionEl) cfg.captionEl.innerHTML = '<b class="vz-stepno">' + (i + 1) + "/" + n + "</b> " + (cfg.caption(i) || "");
      cfg.run(i, function () { if (my === tok) schedule(); }, function () { return my === tok; });
    }
    function schedule() {
      if (!playing) return;
      timer = setTimeout(next, (cfg.hold ? cfg.hold(cur) : 1500) / ctx.speed);
    }
    function next() {
      if (cur >= n - 1) {
        if (cfg.loop === false) { pause(); return; }
        go(0); return;
      }
      go(cur + 1);
    }
    function play() {
      if (playing) return;
      playing = true; bPlay.innerHTML = "❚❚ Pause"; root.classList.add("vz-playing");
      if (cur >= n - 1) go(0); else next();
    }
    function pause() { playing = false; bPlay.innerHTML = "▶ Play"; root.classList.remove("vz-playing"); clearTimeout(timer); }
    function reset() {
      pause(); tok++; cur = -1; setDots();
      cfg.reset();
      if (cfg.captionEl) cfg.captionEl.innerHTML = cfg.intro || "Press <b>Play</b>, or use <b>Step</b> to walk through it at your own pace.";
    }
    bPlay.onclick = function () { if (playing) { userPaused = true; pause(); } else { userPaused = false; play(); } };
    bStep.onclick = function () { userPaused = true; pause(); if (cur >= n - 1) go(0); else go(cur + 1); };
    bReset.onclick = function () { userPaused = true; reset(); };
    sp.onchange = function () { ctx.speed = +sp.value; };
    reset();
    if (cfg.autoplay !== false && !REDUCE && "IntersectionObserver" in window) {
      io = new IntersectionObserver(function (es) {
        es.forEach(function (e) {
          if (e.isIntersecting) { if (!userPaused) play(); }
          else pause();
        });
      }, { threshold: 0.35 });
      io.observe(root);
    }
    return {
      play: play, pause: pause, reset: reset, go: go,
      destroy: function () { pause(); tok++; if (io) io.disconnect(); if (bar.parentNode) bar.parentNode.removeChild(bar); }
    };
  }

  /* ---------- FLOW widget ---------- */
  register("flow", function (root, o) {
    frame(root, o, "flow");
    var W = o.width || 640, H = o.height || 300;
    var stage = h("div", "vz-stage", root);
    var svg = s("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": o.title || "animated diagram" }, stage);
    var id = "vz" + (++uid);
    var defs = s("defs", null, svg);
    [["a", "var(--muted)"], ["b", "var(--brand)"]].forEach(function (m) {
      var mk = s("marker", { id: id + m[0], viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 9, markerHeight: 9, markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" }, defs);
      s("path", { d: "M0,0 L10,5 L0,10 z", style: "fill:" + m[1] + ";fill:context-stroke" }, mk);
    });
    var gZ = s("g", { "class": "vz-zones" }, svg);
    var gE = s("g", null, svg), gN = s("g", null, svg), gP = s("g", null, svg);
    var cap = h("div", "vz-caption", root);
    var scenWrap = null;

    (o.zones || []).forEach(function (z) {
      var r = s("rect", { x: z.x, y: z.y, width: z.w, height: z.h, rx: 12, "class": "vz-zone" }, gZ);
      applyTone(r, z.tone || "muted");
      if (z.label) text(gZ, z.x + 10, z.y + 13, z.label, { "text-anchor": "start", "class": "vz-zone-label" });
    });

    var nodes = {}, order = [];
    (o.nodes || []).forEach(function (n) {
      n = clone(n);
      var shape = n.shape || "box";
      var dw = shape === "circle" ? 56 : shape === "user" ? 40 : shape === "text" ? 120 : 112;
      var dh = shape === "circle" ? 56 : shape === "user" ? 52 : shape === "db" ? 56 : n.sub ? 54 : 46;
      n.w = n.w || dw; n.h = n.h || dh; n.shape = shape;
      nodes[n.id] = n; order.push(n.id);
    });
    var edges = (o.edges || []).map(function (e) { return clone(e); });
    function ekey(e) { return e.from + ">" + e.to; }

    // base state
    var base = { n: {}, e: {} };
    order.forEach(function (k) {
      var n = nodes[k];
      base.n[k] = { x: n.x, y: n.y, label: n.label || "", sub: n.sub || "", tone: n.tone || "brand", badge: n.badge || "", badgeTone: n.badgeTone || "", down: !!n.down, hidden: !!n.hidden, hl: !!n.hl, dim: !!n.dim };
    });
    edges.forEach(function (e) { base.e[ekey(e)] = { tone: e.tone || "", hidden: !!e.hidden, dashed: !!e.dashed, label: e.label || "" }; });
    var S = clone(base);

    // draw nodes
    order.forEach(function (k) {
      var n = nodes[k], w = n.w, hh = n.h;
      var g = s("g", { "class": "vz-node" }, gN);
      n._g = g;
      if (n.shape === "box") s("rect", { x: -w / 2, y: -hh / 2, width: w, height: hh, rx: 9, "class": "vz-body" }, g);
      else if (n.shape === "circle") s("circle", { r: w / 2, "class": "vz-body" }, g);
      else if (n.shape === "cloud") s("ellipse", { rx: w / 2, ry: hh / 2, "class": "vz-body" }, g);
      else if (n.shape === "queue") {
        s("rect", { x: -w / 2, y: -hh / 2, width: w, height: hh, rx: 6, "class": "vz-body" }, g);
        for (var q = 1; q <= 3; q++) s("line", { x1: w / 2 - q * 12, x2: w / 2 - q * 12, y1: -hh / 2 + 6, y2: hh / 2 - 6, "class": "vz-qline" }, g);
      } else if (n.shape === "db") {
        var ry = 8;
        s("path", { d: "M" + (-w / 2) + "," + (-hh / 2 + ry) + " a" + w / 2 + "," + ry + " 0 0,1 " + w + ",0 v" + (hh - 2 * ry) + " a" + w / 2 + "," + ry + " 0 0,1 " + (-w) + ",0 z", "class": "vz-body" }, g);
        s("path", { d: "M" + (-w / 2) + "," + (-hh / 2 + ry) + " a" + w / 2 + "," + ry + " 0 0,0 " + w + ",0", "class": "vz-dbtop" }, g);
      } else if (n.shape === "user") {
        s("circle", { cx: 0, cy: -12, r: 9, "class": "vz-body" }, g);
        s("path", { d: "M-15,14 Q0,-8 15,14 Z", "class": "vz-body" }, g);
      }
      var ly = n.shape === "user" ? hh / 2 + 10 : n.shape === "db" ? 4 : 0;
      n._label = text(g, 0, ly, "", { "class": "vz-label" });
      n._sub = text(g, 0, ly + 15, "", { "class": "vz-sub" });
      n._ly = ly;
      var bg = s("g", { "class": "vz-badge" }, g);
      n._bRect = s("rect", { rx: 8, height: 16, y: -hh / 2 - 9 }, bg);
      n._bText = text(bg, 0, -hh / 2 - 1, "", {});
      n._bg = bg;
    });

    function clipPt(nid, toward) {
      var n = nodes[nid], st = S.n[nid];
      var c = { x: st.x, y: st.y };
      var dx = toward.x - c.x, dy = toward.y - c.y;
      if (!dx && !dy) return c;
      var len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len, t;
      if (n.shape === "circle") t = n.w / 2 + 3;
      else if (n.shape === "text") t = 0;
      else {
        var hw = n.w / 2 + 3, hh = n.h / 2 + 3;
        t = Math.min(ux ? hw / Math.abs(ux) : Infinity, uy ? hh / Math.abs(uy) : Infinity);
      }
      return { x: c.x + ux * t, y: c.y + uy * t };
    }
    function center(nid) { return { x: S.n[nid].x, y: S.n[nid].y }; }
    function findEdge(a, b) { for (var i = 0; i < edges.length; i++) { var e = edges[i]; if ((e.from === a && e.to === b) || (e.from === b && e.to === a)) return e; } return null; }
    function route(a, b, via, curve) {
      var mids = (via || []).map(function (v) { return typeof v === "string" ? center(v) : v; });
      var A = center(a), B = center(b);
      if (!mids.length && curve) {
        var mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2, dx = B.x - A.x, dy = B.y - A.y, L = Math.hypot(dx, dy) || 1;
        var C = { x: mx - dy / L * curve, y: my + dx / L * curve };
        var p0 = clipPt(a, C), p2 = clipPt(b, C), pts = [];
        for (var i = 0; i <= 24; i++) { var t = i / 24, u = 1 - t; pts.push({ x: u * u * p0.x + 2 * u * t * C.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * C.y + t * t * p2.y }); }
        return pts;
      }
      var first = clipPt(a, mids.length ? mids[0] : B), last = clipPt(b, mids.length ? mids[mids.length - 1] : A);
      return [first].concat(mids, [last]);
    }

    var edgeEls = edges.map(function (e) {
      var p = s("path", { "class": "vz-edge" }, gE);
      var lbl = text(gE, 0, 0, "", { "class": "vz-elabel" });
      return { e: e, p: p, l: lbl };
    });

    function render() {
      order.forEach(function (k) {
        var n = nodes[k], st = S.n[k], g = n._g;
        g.style.display = st.hidden ? "none" : "";
        g.setAttribute("transform", "translate(" + st.x + "," + st.y + ")");
        applyTone(g, st.down ? "red" : st.tone);
        g.classList.toggle("vz-down", !!st.down);
        g.classList.toggle("vz-hl", !!st.hl);
        g.classList.toggle("vz-dim", !!st.dim);
        var hasSub = !!st.sub && n.shape !== "user";
        setText(n._label, st.label, 0);
        n._label.setAttribute("y", hasSub ? n._ly - 8 : n._ly);
        setText(n._sub, st.sub, 0);
        n._sub.setAttribute("y", n.shape === "user" ? n._ly + 14 : n._ly + 9);
        var b = st.down && !st.badge ? "✕ down" : st.badge;
        n._bg.style.display = b ? "" : "none";
        if (b) {
          setText(n._bText, b, 0);
          var bw = Math.max(22, String(b).length * 6.4 + 12);
          n._bRect.setAttribute("x", n.w / 2 - bw + 6); n._bRect.setAttribute("width", bw);
          n._bText.setAttribute("x", n.w / 2 - bw / 2 + 6);
          applyTone(n._bg, st.badgeTone || (st.down ? "red" : st.tone));
        }
      });
      edgeEls.forEach(function (x) {
        var st = S.e[ekey(x.e)], e = x.e;
        var hid = st.hidden || S.n[e.from].hidden || S.n[e.to].hidden;
        x.p.style.display = hid ? "none" : ""; x.l.style.display = hid ? "none" : "";
        if (hid) return;
        var pts = route(e.from, e.to, e.via, e.curve);
        x.p.setAttribute("d", pathD(pts));
        x.p.classList.toggle("vz-dashed", !!st.dashed);
        x.p.style.stroke = st.tone ? tone(st.tone)[0] : "";
        var mk = e.arrow === false ? null : "url(#" + id + (st.tone ? "b" : "a") + ")";
        if (mk) x.p.setAttribute("marker-end", mk); else x.p.removeAttribute("marker-end");
        if (e.both) x.p.setAttribute("marker-start", mk || "url(#" + id + "a)");
        var mid = along(pts, 0.5);
        x.l.setAttribute("x", mid.x + (e.lx || 0)); x.l.setAttribute("y", mid.y - 9 + (e.ly || 0));
        setText(x.l, st.label, mid.x + (e.lx || 0));
      });
    }

    var steps = o.steps || [];
    var timers = [], anims = [];
    function clearRun() {
      timers.forEach(clearTimeout); timers = [];
      anims.forEach(function (a) { a.cancel(); }); anims = [];
      while (gP.firstChild) gP.removeChild(gP.firstChild);
      Array.prototype.forEach.call(gE.querySelectorAll(".vz-on"), function (p) { p.classList.remove("vz-on"); });
    }
    function stateAt(i, withThen) {
      var st = clone(base);
      for (var j = 0; j <= i; j++) {
        var sj = steps[j];
        if (sj.set) merge(st.n, sj.set);
        if (sj.edgeSet) merge(st.e, sj.edgeSet);
        if (j < i || withThen) {
          if (sj.then) merge(st.n, sj.then);
          if (sj.edgeThen) merge(st.e, sj.edgeThen);
        }
      }
      return st;
    }
    function pulse(nid) {
      var g = nodes[nid] && nodes[nid]._g;
      if (!g || REDUCE) return;
      g.classList.remove("vz-pulse"); void g.getBBox(); g.classList.add("vz-pulse");
      timers.push(setTimeout(function () { g.classList.remove("vz-pulse"); }, 650));
    }
    function launch(p, dur, cb) {
      if (!nodes[p.from] || !nodes[p.to]) { cb(); return; }
      var e = findEdge(p.from, p.to);
      var curve = e && !p.via ? (e.from === p.from ? e.curve : -(e.curve || 0)) : 0;
      var pts = route(p.from, p.to, p.via || (e && e.from === p.from ? e.via : e && e.via ? e.via.slice().reverse() : null), curve);
      var g = s("g", { "class": "vz-packet" }, gP);
      applyTone(g, p.tone || "brand");
      if (p.shape === "square") s("rect", { x: -7, y: -7, width: 14, height: 14, rx: 3 }, g);
      else s("circle", { r: p.r || 7 }, g);
      if (p.label) text(g, 0, -15, p.label, { "class": "vz-plabel" });
      var ep = null;
      if (e) { for (var i = 0; i < edgeEls.length; i++) if (edgeEls[i].e === e) ep = edgeEls[i].p; if (ep) ep.classList.add("vz-on"); }
      g.setAttribute("transform", "translate(" + pts[0].x + "," + pts[0].y + ")");
      var a = animate(dur, function (t) { var q = along(pts, t); g.setAttribute("transform", "translate(" + q.x.toFixed(1) + "," + q.y.toFixed(1) + ")"); }, function () {
        if (p.lost) { g.classList.add("vz-lost"); timers.push(setTimeout(function () { if (g.parentNode) g.parentNode.removeChild(g); }, 500)); }
        else if (!p.stay && g.parentNode) g.parentNode.removeChild(g);
        if (ep) ep.classList.remove("vz-on");
        cb();
      });
      anims.push(a);
    }
    function expand(list) {
      var out = [];
      list.forEach(function (p) {
        var c = p.count || 1;
        for (var i = 0; i < c; i++) { var q = clone(p); q.delay = (p.delay || 0) + i * (p.gap || 260); out.push(q); }
      });
      return out;
    }
    function run(i, done, alive) {
      clearRun();
      S = stateAt(i, false); render();
      var st = steps[i];
      var list = expand(st.packets || []);
      if (!list.length) { S = stateAt(i, true); render(); done(); return; }
      var remaining = list.length, acc = 0;
      list.forEach(function (p) {
        var dur = p.dur || st.dur || 1000;
        var delay = (p.delay || 0) + (st.seq ? acc : 0);
        if (st.seq) acc += dur + 120;
        timers.push(setTimeout(function () {
          if (!alive()) return;
          launch(p, REDUCE ? 0 : dur / player.ctx.speed, function () {
            if (!alive()) return;
            if (p.pulse !== false && !p.lost) pulse(p.to);
            if (p.then) { merge(S.n, p.then); render(); }
            remaining--;
            if (remaining === 0) { S = stateAt(i, true); render(); done(); }
          });
        }, REDUCE ? 0 : delay / player.ctx.speed));
      });
    }

    var ctx = { speed: 1 };
    var player = { ctx: ctx };
    var P = null;
    function build(stepsArr, autoplay, loop) {
      if (P) P.destroy();
      steps = stepsArr;
      P = createPlayer(root, {
        ctx: ctx, count: steps.length, captionEl: cap, intro: o.intro,
        caption: function (i) { return steps[i].caption || ""; },
        hold: function (i) { return steps[i].hold || o.hold || 1500; },
        run: run,
        reset: function () { clearRun(); S = clone(base); render(); },
        loop: loop, autoplay: autoplay
      });
    }
    if (o.scenarios && o.scenarios.length) {
      scenWrap = h("div", "vz-scen", root);
      root.insertBefore(scenWrap, stage);
      o.scenarios.forEach(function (sc, k) {
        var b = h("button", "vz-chip" + (k === 0 ? " on" : ""), scenWrap, sc.label);
        b.onclick = function () {
          Array.prototype.forEach.call(scenWrap.children, function (c) { c.classList.remove("on"); });
          b.classList.add("on");
          build(sc.steps, false, sc.loop === true);
          P.play();
        };
      });
      build(o.scenarios[0].steps, o.autoplay, o.scenarios[0].loop !== false && o.loop !== false);
    } else {
      build(steps, o.autoplay, o.loop);
    }
    render();
    return { destroy: function () { clearRun(); if (P) P.destroy(); } };
  });

  /* ---------- SEQUENCE widget ---------- */
  register("sequence", function (root, o) {
    frame(root, o, "sequence");
    var actors = o.actors || [], msgs = o.messages || [];
    var W = o.width || 640, rowH = o.rowH || 40, top = 58;
    var H = top + msgs.length * rowH + 24;
    var stage = h("div", "vz-stage", root);
    var svg = s("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": o.title || "sequence diagram" }, stage);
    var id = "vz" + (++uid);
    var defs = s("defs", null, svg);
    var mk = s("marker", { id: id + "m", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 10, markerHeight: 10, markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" }, defs);
    s("path", { d: "M0,0 L10,5 L0,10 z", style: "fill:var(--ink);fill:context-stroke" }, mk);
    var pad = o.pad || 70, X = {};
    actors.forEach(function (a, i) {
      var x = actors.length === 1 ? W / 2 : pad + i * (W - 2 * pad) / (actors.length - 1);
      X[a.id] = x;
      var g = s("g", { "class": "vz-node" }, svg);
      applyTone(g, a.tone || "brand");
      s("line", { x1: x, x2: x, y1: 40, y2: H - 8, "class": "vz-lifeline" }, svg);
      s("rect", { x: x - 58, y: 8, width: 116, height: 32, rx: 8, "class": "vz-body" }, g);
      text(g, x, 24, a.label, { "class": "vz-label" });
    });
    var mEls = msgs.map(function (m, i) {
      var y = top + i * rowH + rowH / 2;
      var g = s("g", { "class": "vz-msg" }, svg);
      applyTone(g, m.tone || "brand");
      var x1 = X[m.from], x2 = X[m.to], line, lbl;
      if (m.from === m.to) {
        line = s("path", { d: "M" + x1 + "," + (y - 8) + " h34 v16 h-30", "class": "vz-mline", "marker-end": "url(#" + id + "m)" }, g);
        lbl = text(g, x1 + 42, y, m.label, { "class": "vz-mlabel", "text-anchor": "start" });
      } else {
        line = s("line", { x1: x1, y1: y, x2: x1, y2: y, "class": "vz-mline", "marker-end": "url(#" + id + "m)" }, g);
        lbl = text(g, (x1 + x2) / 2, y - 10, m.label, { "class": "vz-mlabel" });
      }
      if (m.dashed) line.classList.add("vz-dashed");
      if (m.lost) line.classList.add("vz-lostline");
      return { g: g, line: line, lbl: lbl, x1: x1, x2: x2, y: y, self: m.from === m.to };
    });
    var cap = h("div", "vz-caption", root);
    var anims = [];
    function show(i, full) {
      var e = mEls[i];
      e.g.style.display = "";
      if (!e.self) e.line.setAttribute("x2", full ? e.x2 : e.x1);
      e.lbl.style.opacity = full ? 1 : 0;
    }
    function reset() { anims.forEach(function (a) { a.cancel(); }); anims = []; mEls.forEach(function (e) { e.g.style.display = "none"; e.g.classList.remove("vz-cur"); }); }
    var ctx = { speed: 1 };
    var P = createPlayer(root, {
      ctx: ctx, count: msgs.length, captionEl: cap, intro: o.intro, loop: o.loop, autoplay: o.autoplay,
      caption: function (i) { return msgs[i].note || msgs[i].label; },
      hold: function (i) { return msgs[i].hold || o.hold || 1400; },
      reset: reset,
      run: function (i, done, alive) {
        reset();
        for (var j = 0; j < i; j++) show(j, true);
        var e = mEls[i];
        show(i, false); e.g.classList.add("vz-cur");
        if (e.self) { e.lbl.style.opacity = 1; done(); return; }
        anims.push(animate(REDUCE ? 0 : 750 / ctx.speed, function (t) {
          e.line.setAttribute("x2", e.x1 + (e.x2 - e.x1) * t);
          e.lbl.style.opacity = t;
        }, function () { if (alive()) done(); }));
      }
    });
    return { destroy: function () { reset(); P.destroy(); } };
  });

  /* ---------- CALC widget ---------- */
  var FMT = {
    num: function (v) {
      var a = Math.abs(v);
      if (a >= 1e12) return (v / 1e12).toFixed(a >= 1e13 ? 0 : 1) + " T";
      if (a >= 1e9) return (v / 1e9).toFixed(a >= 1e10 ? 0 : 1) + " B";
      if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1) + " M";
      if (a >= 1e3) return (v / 1e3).toFixed(a >= 1e4 ? 0 : 1) + " K";
      return (Math.round(v * 100) / 100).toString();
    },
    int: function (v) { return Math.round(v).toLocaleString(); },
    bytes: function (v) {
      var u = ["B", "KB", "MB", "GB", "TB", "PB", "EB"], i = 0;
      while (Math.abs(v) >= 1000 && i < u.length - 1) { v /= 1000; i++; }
      return (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + " " + u[i];
    },
    time: function (sec) {
      var a = Math.abs(sec);
      if (a < 1e-6) return (sec * 1e9).toFixed(1) + " ns";
      if (a < 1e-3) return (sec * 1e6).toFixed(1) + " µs";
      if (a < 1) return (sec * 1e3).toFixed(1) + " ms";
      if (a < 60) return sec.toFixed(1) + " s";
      if (a < 3600) return (sec / 60).toFixed(1) + " min";
      if (a < 86400) return (sec / 3600).toFixed(1) + " hours";
      return (sec / 86400).toFixed(2) + " days";
    },
    pct: function (v) { return (v * 100).toFixed(v > 0.999 ? 4 : 2).replace(/\.?0+$/, "") + "%"; },
    pct100: function (v) { return (+v).toFixed(4).replace(/\.?0+$/, "") + "%"; },
    fixed1: function (v) { return (+v).toFixed(1); },
    fixed2: function (v) { return (+v).toFixed(2); },
    raw: function (v) { return String(v); }
  };
  function fmt(v, f, unit) {
    if (typeof v !== "number" || !isFinite(v)) return String(v);
    var out = (FMT[f || "num"] || FMT.num)(v);
    return unit ? out + " " + unit : out;
  }
  register("calc", function (root, o) {
    frame(root, o, "calc");
    var box = h("div", "vz-calc", root);
    if (o.presets) {
      var pw = h("div", "vz-scen", box);
      o.presets.forEach(function (p) {
        var b = h("button", "vz-chip", pw, p.label);
        b.onclick = function () { for (var k in p.values) setVal(k, p.values[k]); update(); };
      });
    }
    var ins = h("div", "vz-inputs", box);
    var outs = h("div", "vz-outputs", box);
    var vals = {}, ctl = {};
    var names = (o.inputs || []).map(function (i) { return i.id; });
    (o.inputs || []).forEach(function (inp) {
      var row = h("label", "vz-in", ins);
      h("span", "vz-in-l", row, inp.label);
      var r = h("input", null, row);
      r.type = "range";
      var outv = h("output", "vz-in-v", row);
      var lg = !!inp.log;
      if (lg) { r.min = 0; r.max = 1000; r.step = 1; } else { r.min = inp.min; r.max = inp.max; r.step = inp.step || 1; }
      function toVal(pos) { return lg ? inp.min * Math.pow(inp.max / inp.min, pos / 1000) : +pos; }
      function toPos(v) { return lg ? 1000 * Math.log(v / inp.min) / Math.log(inp.max / inp.min) : v; }
      ctl[inp.id] = { r: r, out: outv, inp: inp, toPos: toPos };
      r.oninput = function () {
        var v = toVal(+r.value);
        if (lg && inp.round !== false) { var mag = Math.pow(10, Math.floor(Math.log10(v)) - 1); v = Math.round(v / mag) * mag; }
        vals[inp.id] = v; outv.textContent = fmt(v, inp.format, inp.unit); update();
      };
      setVal(inp.id, inp.value);
    });
    function setVal(k, v) { var c = ctl[k]; if (!c) return; vals[k] = v; c.r.value = c.toPos(v); c.out.textContent = fmt(v, c.inp.format, c.inp.unit); }
    var fns = (o.outputs || []).map(function (out) {
      var card = h("div", "vz-out", outs);
      if (out.tone) applyTone(card, out.tone);
      h("div", "vz-out-l", card, out.label);
      var v = h("div", "vz-out-v", card);
      var barF = null;
      if (out.bar) { var tr = h("div", "vz-bar", card); barF = h("div", "vz-bar-f", tr); }
      var note = out.note ? h("div", "vz-out-n", card) : null;
      var f = new Function(names.join(","), "var V=arguments;with(Math){return (" + out.expr + ");}");
      var bf = out.bar ? new Function(names.join(","), "with(Math){return (" + out.bar + ");}") : null;
      var nf = out.note ? new Function(names.join(","), "with(Math){return (" + out.note + ");}") : null;
      return { f: f, v: v, out: out, bf: bf, barF: barF, nf: nf, note: note, card: card };
    });
    function update() {
      var args = names.map(function (k) { return vals[k]; });
      fns.forEach(function (x) {
        var r;
        try { r = x.f.apply(null, args); } catch (e) { r = "?"; }
        x.v.textContent = typeof r === "number" ? fmt(r, x.out.format, x.out.unit) : r;
        if (x.bf) { var b = 0; try { b = x.bf.apply(null, args); } catch (e) {} x.barF.style.width = Math.max(0, Math.min(1, b)) * 100 + "%"; }
        if (x.nf) { try { x.note.innerHTML = x.nf.apply(null, args); } catch (e) {} }
      });
    }
    if (o.caption) h("div", "vz-caption", root, o.caption);
    update();
    return { destroy: function () {} };
  });

  /* ---------- BARS widget ---------- */
  register("bars", function (root, o) {
    frame(root, o, "bars");
    var items = o.items || [];
    var log = o.log !== false;
    var top = h("div", "vz-scen", root);
    var replay = h("button", "vz-chip", top, "↺ Replay");
    var tLog = null, tLin = null;
    if (o.toggle !== false) {
      tLog = h("button", "vz-chip" + (log ? " on" : ""), top, "Log scale");
      tLin = h("button", "vz-chip" + (!log ? " on" : ""), top, "Linear scale");
    }
    var list = h("div", "vz-bars", root);
    var max = 0, min = Infinity;
    items.forEach(function (it) { max = Math.max(max, it.value); min = Math.min(min, it.value); });
    var rows = items.map(function (it) {
      var r = h("div", "vz-brow", list);
      h("div", "vz-bl", r, it.label);
      var tr = h("div", "vz-btrack", r);
      var f = h("div", "vz-bfill", tr);
      applyTone(f, it.tone || "brand");
      h("div", "vz-bv", r, it.display || fmt(it.value, o.format, o.unit));
      return { f: f, it: it };
    });
    function width(v) {
      if (!log) return Math.max(0.4, v / max * 100);
      var lo = Math.log10(min) - 0.5, hi = Math.log10(max);
      return Math.max(2, (Math.log10(v) - lo) / (hi - lo) * 100);
    }
    var timers = [];
    function play() {
      timers.forEach(clearTimeout); timers = [];
      rows.forEach(function (r) { r.f.style.transition = "none"; r.f.style.width = "0"; });
      void list.offsetWidth;
      rows.forEach(function (r, i) {
        timers.push(setTimeout(function () { r.f.style.transition = ""; r.f.style.width = width(r.it.value) + "%"; }, REDUCE ? 0 : i * 140));
      });
    }
    replay.onclick = play;
    if (tLog) {
      tLog.onclick = function () { log = true; tLog.classList.add("on"); tLin.classList.remove("on"); play(); };
      tLin.onclick = function () { log = false; tLin.classList.add("on"); tLog.classList.remove("on"); play(); };
    }
    if (o.caption) h("div", "vz-caption", root, o.caption);
    var played = false;
    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting && !played) { played = true; play(); } }); }, { threshold: 0.3 });
      io.observe(root);
    } else play();
    return { destroy: function () { timers.forEach(clearTimeout); } };
  });

  /* ---------- TABS widget ---------- */
  register("tabs", function (root, o) {
    root.classList.add("vz-tabs");
    var bar = h("div", "vz-tabbar", root);
    var body = h("div", "vz-tabbody", root);
    var cur = null;
    function open(k) {
      if (cur && cur.destroy) cur.destroy();
      body.innerHTML = "";
      Array.prototype.forEach.call(bar.children, function (b, j) { b.classList.toggle("on", j === k); });
      var t = o.tabs[k];
      if (t.text) h("p", "vz-tabtext", body, t.text);
      var inner = h("div", "viz", body);
      var opts = t.opts || {};
      if (opts.autoplay === undefined) opts.autoplay = true;
      cur = mount(inner, t.viz || "flow", opts);
    }
    (o.tabs || []).forEach(function (t, k) {
      var b = h("button", "vz-tab", bar, t.label);
      b.onclick = function () { open(k); };
    });
    open(0);
    return { destroy: function () { if (cur && cur.destroy) cur.destroy(); } };
  });

  /* ---------- mounting ---------- */
  function register(name, fn) { registry[name] = fn; }
  function mount(el, name, opts) {
    var fn = registry[name];
    if (!fn) { el.innerHTML = '<div class="vz-err">Unknown diagram type: ' + name + "</div>"; return null; }
    try { return fn(el, opts || {}, api) || null; }
    catch (err) {
      console.error("SDViz", name, err);
      el.insertAdjacentHTML("beforeend", '<div class="vz-err">This diagram failed to load.</div>');
      return null;
    }
  }
  function mountAll(scope) {
    Array.prototype.forEach.call((scope || document).querySelectorAll(".viz[data-viz]"), function (el) {
      if (el.__vz) return;
      el.__vz = true;
      var opts = {};
      var js = el.querySelector('script[type="application/json"]');
      try {
        if (js) { opts = JSON.parse(js.textContent); js.parentNode.removeChild(js); }
        else if (el.getAttribute("data-opts")) opts = JSON.parse(el.getAttribute("data-opts"));
      } catch (e) {
        console.error("SDViz bad JSON in", el, e);
        el.innerHTML = '<div class="vz-err">Diagram options are not valid JSON.</div>';
        return;
      }
      mount(el, el.getAttribute("data-viz"), opts);
    });
  }
  var api = { register: register, mount: mount, mountAll: mountAll, s: s, h: h, text: text, setText: setText, animate: animate, applyTone: applyTone, tone: tone, createPlayer: createPlayer, frame: frame, fmt: fmt, along: along, reduceMotion: REDUCE };
  window.SDViz = api;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { mountAll(); });
  else setTimeout(mountAll, 0);
})();
