(() => {
  const $ = (id) => document.getElementById(id);
  const LABELS = { "claude-haiku": "Claude Haiku 4.5", "gpt-4.1-mini": "GPT-4.1 mini", "deepseek-v3.1": "DeepSeek V3.1", "llama-3.3-70b": "Llama 3.3 70B", "qwen3-235b": "Qwen3 235B" };
  const S = { model: sessionStorage.getItem("velum:model") || "claude-haiku", history: [], busy: false, remaining: null, balance: null, credits: null, prices: {} };
  const CHAIN = { id: 99901, hex: "0x1863d", rpc: "https://rpc.elysium.kinetiq.xyz", explorer: "https://elyscan.live" };
  const toHex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
  function accessKey() {
    let k = localStorage.getItem("velum:key");
    if (!/^[0-9a-f]{64}$/.test(k || "")) { k = toHex(crypto.getRandomValues(new Uint8Array(32))); localStorage.setItem("velum:key", k); }
    return k;
  }
  async function accountOf(k) { return "0x" + toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(k.match(/../g).map((b) => parseInt(b, 16)))))); }
  const fmt = (wei) => { const n = Number(BigInt(wei)) / 1e18; return n === 0 ? "0" : n < 0.0001 ? n.toExponential(2) : n.toFixed(4).replace(/\.?0+$/, ""); };

  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function inline(s) {
    return s
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener nofollow">$1</a>');
  }
  function md(src) {
    const parts = src.split(/```/);
    let out = "";
    parts.forEach((p, i) => {
      if (i % 2) { const nl = p.indexOf("\n"); out += `<pre><code>${esc(nl >= 0 ? p.slice(nl + 1) : p).replace(/\n$/, "")}</code></pre>`; return; }
      const blocks = esc(p).split(/\n{2,}/);
      for (const b of blocks) {
        const t = b.trim(); if (!t) continue;
        const lines = t.split("\n");
        if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) out += "<ul>" + lines.map((l) => `<li>${inline(l.replace(/^\s*[-*•]\s+/, ""))}</li>`).join("") + "</ul>";
        else if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) out += `<ol start="${parseInt(lines[0], 10) || 1}">` + lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)]\s+/, ""))}</li>`).join("") + "</ol>";
        else if (/^#{1,4}\s/.test(t) && lines.length === 1) out += `<h4>${inline(t.replace(/^#+\s/, ""))}</h4>`;
        else out += `<p>${inline(lines.map((l) => l.replace(/^#{1,4}\s/, "")).join("<br>"))}</p>`;
      }
    });
    return out;
  }

  function renderModels(list) {
    const el = $("models"); el.innerHTML = "";
    if (!list.includes(S.model)) S.model = list[0];
    list.forEach((m) => {
      const b = document.createElement("button"); b.type = "button";
      b.textContent = LABELS[m] || m; b.className = m === S.model ? "on" : "";
      b.onclick = () => { S.model = m; sessionStorage.setItem("velum:model", m); renderModels(list); };
      el.appendChild(b);
    });
  }
  function setRemaining(n) {
    if (n !== undefined) S.remaining = n;
    const el = $("remaining"), r = S.remaining;
    el.textContent = r == null ? "free preview" : `${r} free messages left today`;
    if (S.credits) {
      el.append(" · ");
      const a = document.createElement("a"); a.textContent = S.balance && BigInt(S.balance) > 0n ? `${fmt(S.balance)} HYPE credits` : "top up credits"; a.onclick = openCredits; el.append(a);
    }
  }
  async function loadInfo() {
    const d = await (await fetch("/api/chat", { headers: { "x-velum-key": accessKey() } })).json();
    renderModels(d.models); S.credits = d.credits; S.prices = d.prices || {}; S.balance = d.balance;
    $("crbtn").hidden = !S.credits;
    setRemaining(d.remaining); renderCredits();
  }
  function renderCredits() {
    $("cr-bal").textContent = S.balance == null ? "…" : fmt(S.balance);
    const k = accessKey(); $("cr-key").textContent = k.slice(0, 10) + "…" + k.slice(-6);
    $("cr-prices").innerHTML = Object.entries(S.prices).map(([m, w]) => `<span>${esc(LABELS[m] || m)}</span><b>${fmt(w)} HYPE / msg</b>`).join("");
  }
  function openCredits() { renderCredits(); $("cr").hidden = false; }
  async function topUp() {
    const btn = $("cr-top");
    if (!window.ethereum) return alert("No wallet found. Install MetaMask or Rabby.");
    let wei;
    try {
      const { ethers } = await import("/vendor/ethers-6.13.4.min.js");
      wei = ethers.parseEther($("cr-amt").value.trim() || "0");
      if (wei <= 0n) throw new Error("Enter an amount in HYPE");
      btn.disabled = true; btn.textContent = "Confirm…";
      const eth = window.ethereum;
      const [acc] = await eth.request({ method: "eth_requestAccounts" });
      try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN.hex }] }); }
      catch (e) { if (e.code !== 4902) throw e; await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: CHAIN.hex, chainName: "Elysium", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: [CHAIN.rpc], blockExplorerUrls: [CHAIN.explorer] }] }); }
      const signer = await new ethers.BrowserProvider(eth, "any").getSigner(acc);
      const c = new ethers.Contract(S.credits, ["function deposit(bytes32 account) payable"], signer);
      const tx = await c.deposit(await accountOf(accessKey()), { value: wei });
      btn.textContent = "Confirming…";
      await tx.wait();
      for (let i = 0; i < 6; i++) { await loadInfo(); if (S.balance && BigInt(S.balance) > 0n) break; await new Promise((r) => setTimeout(r, 2000)); }
      btn.textContent = "Done ✓"; setTimeout(() => (btn.textContent = "Top up"), 2500);
    } catch (e) { btn.textContent = "Top up"; alert(e?.shortMessage || e?.message || String(e)); }
    finally { btn.disabled = false; }
  }

  function add(role, text) {
    $("hero").style.display = "none";
    const m = document.createElement("div"); m.className = "msg " + role;
    m.innerHTML = `<span class="who">${role === "user" ? "YOU" : role === "err" ? "ERROR" : "VELUM AI"}</span><div class="body"></div>`;
    const body = m.querySelector(".body");
    if (role === "bot") body.innerHTML = md(text); else body.textContent = text;
    $("thread").appendChild(m); scroll(); return m;
  }
  function scroll() { const s = $("scroll"); s.scrollTop = s.scrollHeight; }
  function grow() { const t = $("prompt"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 200) + "px"; $("send").disabled = S.busy || !t.value.trim(); }

  async function ask(text) {
    if (S.busy || !text.trim()) return;
    S.busy = true; $("prompt").value = ""; grow();
    S.history.push({ role: "user", content: text });
    add("user", text);
    const m = add("bot", ""); const body = m.querySelector(".body"); body.classList.add("typing");
    const label = LABELS[S.model] || S.model;
    let acc = "";
    try {
      const r = await fetch("/api/chat", { method: "POST", body: JSON.stringify({ model: S.model, messages: S.history }), headers: { "content-type": "application/json", "x-velum-key": accessKey() } });
      if (!r.ok) { const e = await r.json().catch(() => ({})); if (e.balance !== undefined) S.balance = e.balance; if (e.remaining === 0) setRemaining(0); if (r.status === 402 && S.credits) openCredits(); throw new Error(e.error || `Request failed (${r.status})`); }
      if (r.headers.get("x-balance")) S.balance = r.headers.get("x-balance");
      setRemaining(Number(r.headers.get("x-remaining")));
      const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = "";
      for (;;) {
        const { value, done } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith("data:")) continue;
          const d = line.slice(5).trim(); if (d === "[DONE]") continue;
          try { const j = JSON.parse(d); if (j.error) throw new Error(j.error.message || "Model error"); const c = j.choices?.[0]?.delta?.content; if (c) { acc += c; body.innerHTML = md(acc); scroll(); } }
          catch (e) { if (e.message && !(e instanceof SyntaxError)) throw e; }
        }
      }
      if (!acc) throw new Error("Empty response, try another model");
      S.history.push({ role: "assistant", content: acc });
      const meta = document.createElement("span"); meta.className = "meta"; meta.textContent = label; m.appendChild(meta);
    } catch (e) {
      S.history.pop(); m.remove(); add("err", e.message || String(e));
    } finally { body.classList.remove("typing"); S.busy = false; grow(); $("prompt").focus(); }
  }

  $("form").onsubmit = (e) => { e.preventDefault(); ask($("prompt").value); };
  $("prompt").addEventListener("input", grow);
  $("prompt").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.matchMedia("(min-width:861px)").matches) { e.preventDefault(); $("form").requestSubmit(); } });
  $("sugg").querySelectorAll("button").forEach((b) => (b.onclick = () => ask(b.textContent)));
  $("newchat").onclick = () => { S.history = []; $("thread").innerHTML = ""; $("hero").style.display = ""; $("prompt").focus(); };
  $("burger").onclick = () => { $("burger").classList.toggle("open"); $("links").classList.toggle("open"); };
  renderModels(Object.keys(LABELS)); grow();
  $("crbtn").onclick = openCredits;
  $("cr-close").onclick = () => ($("cr").hidden = true);
  $("cr").onclick = (e) => { if (e.target.id === "cr") $("cr").hidden = true; };
  $("cr-top").onclick = topUp;
  $("cr-copy").onclick = async () => { await navigator.clipboard.writeText(accessKey()); $("cr-copy").textContent = "Copied"; setTimeout(() => ($("cr-copy").textContent = "Copy"), 1500); };
  $("cr-imp").onclick = () => {
    const k = (prompt("Paste your Velum access key") || "").trim().toLowerCase();
    if (!k) return; if (!/^[0-9a-f]{64}$/.test(k)) return alert("That is not a Velum access key");
    localStorage.setItem("velum:key", k); loadInfo();
  };
  loadInfo().catch(() => setRemaining(null));
})();
