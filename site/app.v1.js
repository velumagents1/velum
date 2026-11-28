(() => {
  const GLYPHS = "!<>-_\\/[]{}=+*^?#&$%|.~:;";
  const rand = (s) => s[Math.floor(Math.random() * s.length)];
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // nav
  const nav = document.querySelector(".nav");
  const onScroll = () => nav.classList.toggle("scrolled", scrollY > 8);
  addEventListener("scroll", onScroll, { passive: true }); onScroll();
  const burger = document.getElementById("burger"), links = document.getElementById("links");
  if (burger) {
    burger.addEventListener("click", () => { burger.classList.toggle("open"); links.classList.toggle("open"); });
    links.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => { burger.classList.remove("open"); links.classList.remove("open"); }));
  }

  // reveal
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.12 });
  document.querySelectorAll(".reveal").forEach((el) => io.observe(el));

  // hero fill
  const fillEl = document.querySelector(".hero-title span:last-child");
  if (fillEl) { let f = 0; const t = setInterval(() => { f += 2; fillEl.style.setProperty("--fill", f + "%"); if (f >= 100) clearInterval(t); }, reduce ? 0 : 18); }

  // scramble eyebrow
  document.querySelectorAll("[data-scramble]").forEach((el) => {
    setInterval(() => { el.textContent = Array.from({ length: 8 }, () => rand(GLYPHS)).join(""); }, 120);
  });

  // redaction widths
  document.querySelectorAll("[data-redact]").forEach((el) => { el.style.width = 60 + Math.random() * 30 + "px"; });

  // cipher text
  const hex = "0123456789abcdef";
  document.querySelectorAll("[data-cipher]").forEach((el) => {
    setInterval(() => { el.textContent = Array.from({ length: 12 }, () => rand(hex)).join(""); }, 260);
  });

  // typing prompt
  const prompts = ['"compare these two contracts…"', '"summarise the board memo…"', '"is this wallet flagged?"', '"price a 30 day put on…"'];
  document.querySelectorAll("[data-prompt]").forEach((el) => {
    let i = 0, j = 0, dir = 1;
    setInterval(() => {
      const p = prompts[i]; j += dir;
      if (j > p.length + 14) dir = -1;
      if (j <= 0) { dir = 1; i = (i + 1) % prompts.length; }
      el.textContent = p.slice(0, Math.max(0, Math.min(j, p.length)));
    }, 55);
  });

  // copy
  document.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
    const t = document.querySelector(b.dataset.copy).textContent.trim();
    try { await navigator.clipboard.writeText(t); } catch (_) {}
    const o = b.textContent; b.textContent = "Copied"; setTimeout(() => (b.textContent = o), 1400);
  }));

  // background veil: drifting glyph field that hides near the cursor
  const c = document.getElementById("veil");
  if (!c || reduce) return;
  const ctx = c.getContext("2d");
  let W, H, cols, rows, cells, size;
  const mouse = { x: -999, y: -999 };
  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight; c.width = W * dpr; c.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    size = W < 700 ? 18 : 22; cols = Math.ceil(W / size); rows = Math.ceil(H / size);
    cells = Array.from({ length: cols * rows }, () => ({ g: rand(GLYPHS), a: Math.random() * 0.22, t: Math.random() * 100 }));
    ctx.font = `${size * 0.55}px "Geist Mono", monospace`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  };
  addEventListener("resize", resize); resize();
  addEventListener("pointermove", (e) => { mouse.x = e.clientX; mouse.y = e.clientY; }, { passive: true });
  let last = 0;
  const draw = (ts) => {
    requestAnimationFrame(draw);
    if (ts - last < 66) return; last = ts;
    ctx.clearRect(0, 0, W, H);
    const fade = Math.max(0, 1 - scrollY / (H * 1.2));
    if (fade <= 0) return;
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const cell = cells[y * cols + x];
      if (Math.random() < 0.015) cell.g = rand(GLYPHS);
      const px = x * size + size / 2, py = y * size + size / 2;
      const d = Math.hypot(px - mouse.x, py - mouse.y);
      const wave = 0.5 + 0.5 * Math.sin(ts / 1600 + x * 0.25 + y * 0.18);
      let a = cell.a * wave * fade;
      if (d < 160) a *= d / 160;
      if (a < 0.02) continue;
      ctx.fillStyle = `rgba(255,255,255,${a})`;
      ctx.fillText(cell.g, px, py);
    }
  };
  requestAnimationFrame(draw);
})();
