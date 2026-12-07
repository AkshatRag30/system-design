(function () {
  var PHASES = [
    { n: 1, file: "phase-1-foundations.html", title: "Foundations & Thinking Like a Designer" },
    { n: 2, file: "phase-2-distributed-systems.html", title: "Distributed Systems Core" },
    { n: 3, file: "phase-3-architecture-and-communication.html", title: "Architecture & Communication" },
    { n: 4, file: "phase-4-load-balancing-caching-cdn.html", title: "Load Balancing, Caching & CDN" },
    { n: 5, file: "phase-5-databases-and-storage.html", title: "Databases & Storage" },
    { n: 6, file: "phase-6-async-messaging-kafka.html", title: "Async Processing & Messaging" },
    { n: 7, file: "phase-7-advanced-distributed-patterns.html", title: "Advanced Distributed Patterns" },
    { n: 8, file: "phase-8-case-studies.html", title: "Case Studies From Your Notes" },
    { n: 9, file: "phase-9-interview-mastery.html", title: "Interview Mastery & Classic Problems" }
  ];
  window.SD_PHASES = PHASES;
  var current = parseInt(document.body.getAttribute("data-phase") || "0", 10);
  var store = {
    get: function (k) { try { return JSON.parse(localStorage.getItem("sd:" + k)); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem("sd:" + k, JSON.stringify(v)); } catch (e) {} }
  };
  window.SD_STORE = store;

  // top bar
  var bar = document.createElement("header");
  bar.className = "topbar";
  var pills = PHASES.map(function (p) {
    return '<a href="' + p.file + '" title="' + p.title + '"' + (p.n === current ? ' class="on"' : "") + ">Phase " + p.n + "</a>";
  }).join("");
  bar.innerHTML = '<div class="in"><a class="home" href="index.html">System Design <span>Roadmap</span></a><nav class="phase-pills">' + pills + '</nav></div><div class="progress-bar"></div>';
  document.body.insertBefore(bar, document.body.firstChild);
  var on = bar.querySelector(".phase-pills a.on");
  if (on) on.scrollIntoView({ block: "nearest", inline: "center" });

  var progress = bar.querySelector(".progress-bar");
  window.addEventListener("scroll", function () {
    var h = document.documentElement;
    var pct = (h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight)) * 100;
    progress.style.width = pct + "%";
  }, { passive: true });

  if (!current) return;

  // table of contents + done buttons
  var toc = document.querySelector("nav.toc");
  var sections = Array.prototype.slice.call(document.querySelectorAll("section.topic"));
  var doneKey = "done:" + current;
  var done = store.get(doneKey) || {};
  var links = {};
  if (toc) {
    var ol = document.createElement("ol");
    sections.forEach(function (s, i) {
      if (!s.id) s.id = "t" + (i + 1);
      var h = s.querySelector("h2");
      var li = document.createElement("li");
      var a = document.createElement("a");
      a.href = "#" + s.id;
      a.textContent = h ? h.textContent : "Topic " + (i + 1);
      if (done[s.id]) a.classList.add("done");
      li.appendChild(a); ol.appendChild(li);
      links[s.id] = a;
    });
    toc.innerHTML = "<h4>In this phase</h4>";
    toc.appendChild(ol);
  }
  sections.forEach(function (s) {
    var b = document.createElement("button");
    b.className = "done-btn" + (done[s.id] ? " on" : "");
    b.textContent = done[s.id] ? "✓ Understood" : "Mark as understood";
    b.onclick = function () {
      done[s.id] = !done[s.id];
      store.set(doneKey, done);
      store.set("total:" + current, sections.length);
      b.classList.toggle("on", !!done[s.id]);
      b.textContent = done[s.id] ? "✓ Understood" : "Mark as understood";
      if (links[s.id]) links[s.id].classList.toggle("done", !!done[s.id]);
    };
    s.appendChild(b);
  });
  store.set("total:" + current, sections.length);

  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (e.isIntersecting && links[e.target.id]) {
          Object.keys(links).forEach(function (k) { links[k].classList.remove("active"); });
          links[e.target.id].classList.add("active");
        }
      });
    }, { rootMargin: "-20% 0px -70% 0px" });
    sections.forEach(function (s) { io.observe(s); });
  }

  // pager
  var main = document.querySelector("main");
  var prev = PHASES[current - 2], next = PHASES[current];
  var pager = document.createElement("div");
  pager.className = "pager";
  pager.innerHTML =
    (prev ? '<a class="prev" href="' + prev.file + '"><small>← Previous: Phase ' + prev.n + "</small>" + prev.title + "</a>" : '<a class="prev" href="index.html"><small>← Back to</small>Roadmap</a>') +
    (next ? '<a class="next" href="' + next.file + '"><small>Next: Phase ' + next.n + " →</small>" + next.title + "</a>" : '<a class="next" href="index.html"><small>Finished! →</small>Back to Roadmap</a>');
  if (main) main.appendChild(pager);
})();
