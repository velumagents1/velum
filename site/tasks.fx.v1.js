(() => {
  const c = document.getElementById("field");
  if (!c || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const x = c.getContext("2d"), S = 12, G = 3;
  let w, h, cells = [], dpr = Math.min(devicePixelRatio || 1, 2);
  const tones = ["255,255,255", "160,160,160", "90,90,90"];
  function build() {
    w = innerWidth; h = innerHeight; c.width = w * dpr; c.height = h * dpr; x.setTransform(dpr, 0, 0, dpr, 0, 0);
    cells = [];
    const cols = Math.ceil(w / S), rows = Math.ceil(h / S);
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const edge = Math.min(i, cols - 1 - i) / cols;
      const p = edge < .12 ? .34 - edge * 2.2 : .012;
      if (Math.random() > p) continue;
      cells.push({ x: i * S, y: j * S, t: tones[Math.random() < .08 ? 0 : Math.random() < .5 ? 1 : 2], lo: .03 + Math.random() * .05, hi: .12 + Math.random() * (Math.random() < .06 ? .7 : .22), ph: Math.random() * 6.28, sp: .4 + Math.random() * 1.4, dx: (Math.random() - .5) * 6, dy: -Math.random() * 6 });
    }
  }
  function frame(ms) {
    const t = ms / 1000;
    x.clearRect(0, 0, w, h);
    for (const k of cells) {
      const s = (Math.sin(t * k.sp + k.ph) + 1) / 2;
      x.fillStyle = `rgba(${k.t},${k.lo + (k.hi - k.lo) * s})`;
      x.fillRect(k.x + k.dx * s, k.y + k.dy * s, S - G, S - G);
    }
    if (!document.hidden) requestAnimationFrame(frame);
  }
  build(); requestAnimationFrame(frame);
  addEventListener("resize", () => { clearTimeout(build._t); build._t = setTimeout(build, 150); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) requestAnimationFrame(frame); });
})();
