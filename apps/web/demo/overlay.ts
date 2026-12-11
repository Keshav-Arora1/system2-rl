/**
 * Recording overlay, injected into the page only while the demo is recorded:
 * a caption bar, a visible cursor (headless recordings have none), a "look
 * here" outline and full-screen title cards, styled with the DESIGN.md tokens.
 * None of this ships in the app.
 *
 * The browser window is 1920x1080 and only the app (#root) is zoomed by
 * `scale`, so the video is a true 1080p frame with a 1280-wide layout. The
 * overlay is not zoomed, so element boxes from Playwright line up with it.
 */
export function overlayScript(scale: number): string {
  const px = (n: number) => `${Math.round(n * scale * 10) / 10}px`;
  return `
(() => {
  const S = ${scale};
  const css = \`
  #root { zoom: ${scale}; }
  #s2rl-caption { position: fixed; left: 50%; bottom: ${px(26)}; transform: translateX(-50%); z-index: 2147483000;
    max-width: 78vw; background: #16181b; color: #f1f2ee; font: 500 ${px(22)}/1.35 "Instrument Sans Variable", "Instrument Sans", system-ui, sans-serif;
    padding: ${px(12)} ${px(20)}; border-radius: ${px(4)}; opacity: 0; transition: opacity 180ms ease-out; pointer-events: none; text-align: left; }
  #s2rl-caption.on { opacity: 1; }
  #s2rl-caption small { display: block; font-size: ${px(15)}; color: #b9bec7; margin-top: ${px(4)}; font-weight: 400; }
  #s2rl-cursor { position: fixed; z-index: 2147483001; width: ${px(18)}; height: ${px(18)}; margin: ${px(-9)} 0 0 ${px(-9)}; border-radius: 50%;
    border: ${px(2)} solid #16181b; background: rgba(255,255,255,0.75); left: -60px; top: -60px; pointer-events: none;
    transition: left 520ms cubic-bezier(0.2,0.7,0.2,1), top 520ms cubic-bezier(0.2,0.7,0.2,1); }
  #s2rl-cursor.press { transform: scale(0.7); transition: left 520ms, top 520ms, transform 90ms; }
  #s2rl-ring { position: fixed; z-index: 2147483000; width: ${px(44)}; height: ${px(44)}; margin: ${px(-22)} 0 0 ${px(-22)}; border-radius: 50%;
    border: ${px(2)} solid #16181b; opacity: 0; pointer-events: none; }
  #s2rl-ring.go { animation: s2rl-ring 420ms ease-out; }
  @keyframes s2rl-ring { from { opacity: 0.7; transform: scale(0.4); } to { opacity: 0; transform: scale(1.2); } }
  #s2rl-box { position: fixed; z-index: 2147482999; border: ${px(3)} solid #16181b; border-radius: ${px(3)}; pointer-events: none;
    box-shadow: 0 0 0 ${px(4)} rgba(241,242,238,0.9); opacity: 0; transition: all 260ms cubic-bezier(0.2,0.7,0.2,1); }
  #s2rl-box.on { opacity: 1; }
  #s2rl-card { position: fixed; inset: 0; z-index: 2147483002; background: #f1f2ee; color: #16181b; display: flex; flex-direction: column;
    justify-content: center; padding: 0 12vw; gap: ${px(18)}; opacity: 0; transition: opacity 260ms ease-out; pointer-events: none;
    font-family: "Instrument Sans Variable", "Instrument Sans", system-ui, sans-serif; }
  #s2rl-card.on { opacity: 1; }
  #s2rl-card h1 { font-size: ${px(54)}; margin: 0; letter-spacing: -0.02em; font-weight: 650; }
  #s2rl-card p { font-size: ${px(26)}; margin: 0; max-width: 34ch; line-height: 1.35; color: #16181b; }
  #s2rl-card p.dim { color: #5b6270; font-size: ${px(20)}; }
  \`;
  const ready = () => {
    if (document.getElementById("s2rl-caption")) return;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    for (const id of ["s2rl-caption", "s2rl-cursor", "s2rl-ring", "s2rl-box", "s2rl-card"]) {
      const el = document.createElement("div");
      el.id = id;
      el.setAttribute("aria-hidden", "true");
      document.body.appendChild(el);
    }
  };
  // Log every move of the search timeline, so the soundtrack can follow the playback.
  const watchSlider = () => {
    if (window.__s2rlSlider) return;
    window.__s2rlSlider = [];
    new MutationObserver((records) => {
      for (const r of records) {
        const target = r.target;
        if (target.getAttribute && target.getAttribute("aria-label") === "Search timeline") {
          window.__s2rlSlider.push([Date.now(), Number(target.getAttribute("aria-valuenow"))]);
        }
      }
    }).observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ["aria-valuenow"] });
  };
  const el = (id) => { ready(); return document.getElementById(id); };
  window.__s2rl = {
    caption(text, sub) {
      const c = el("s2rl-caption");
      if (!text) { c.classList.remove("on"); return; }
      c.innerHTML = "";
      c.append(document.createTextNode(text));
      if (sub) { const s = document.createElement("small"); s.textContent = sub; c.append(s); }
      c.classList.add("on");
    },
    cursor(x, y) { const c = el("s2rl-cursor"); c.style.left = x + "px"; c.style.top = y + "px"; },
    press() {
      const c = el("s2rl-cursor"); const r = el("s2rl-ring");
      r.style.left = c.style.left; r.style.top = c.style.top;
      c.classList.add("press"); r.classList.remove("go"); void r.offsetWidth; r.classList.add("go");
      setTimeout(() => c.classList.remove("press"), 140);
    },
    box(rect) {
      const b = el("s2rl-box");
      if (!rect) { b.classList.remove("on"); return; }
      const pad = 6 * S;
      b.style.left = (rect.x - pad) + "px"; b.style.top = (rect.y - pad) + "px";
      b.style.width = (rect.width + 2 * pad) + "px"; b.style.height = (rect.height + 2 * pad) + "px";
      b.classList.add("on");
    },
    card(title, lines) {
      const c = el("s2rl-card");
      if (!title) { c.classList.remove("on"); return; }
      c.innerHTML = "";
      const h = document.createElement("h1"); h.textContent = title; c.append(h);
      for (const line of lines || []) {
        const p = document.createElement("p");
        if (line.startsWith("~")) { p.className = "dim"; p.textContent = line.slice(1); } else { p.textContent = line; }
        c.append(p);
      }
      c.classList.add("on");
    },
  };
  const start = () => { ready(); watchSlider(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
`;
}
