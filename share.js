// ハッピーシェア：友達にシェアすると、シェアした人と、リンクから始めた友達の両方に特典が届く
// サーバーを使わないので、記録はすべてこの端末の中だけ（localStorage）に保存する
const SHARE_KEY = "mms-share";
const APP_URL = "https://fujinomoeko-jpg.github.io/make-me-smile/";

// 特典テーマ。unlock(state) が true なら使える
const THEMES = [
  { id: "default", name: "ひだまり", color: "#ff9f1c", unlock: () => true },
  { id: "sakura", name: "さくら", color: "#f06292", unlock: (s) => s.shares >= 1 || !!s.invitedBy, need: "シェア1回 or 招待で参加" },
  { id: "sky", name: "そら", color: "#3d9be9", unlock: (s) => s.shares >= 1, need: "シェア1回" },
  { id: "mint", name: "ミント", color: "#2bb59a", unlock: (s) => s.shares >= 3, need: "シェア3回" },
  { id: "gold", name: "きらきら", color: "#d4a017", unlock: (s) => s.shares >= 5, need: "シェア5回" },
];

function load() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(SHARE_KEY)) ?? {}; } catch { /* ignore */ }
  s.code ??= Math.random().toString(36).slice(2, 8); // 自分の招待コード
  s.shares ??= 0;
  s.invitedBy ??= null;
  s.theme ??= "default";
  return s;
}
const state = load();
function save() {
  try { localStorage.setItem(SHARE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
}

const $ = (id) => document.getElementById(id);
const shareUrl = () => `${APP_URL}?from=${state.code}`;
const unlockedIds = () => THEMES.filter((t) => t.unlock(state)).map((t) => t.id);

function applyTheme() {
  if (!unlockedIds().includes(state.theme)) state.theme = "default";
  document.documentElement.dataset.theme = state.theme;
}

function render() {
  applyTheme();
  $("shareCount").textContent = `${state.shares}回`;
  const badges = [];
  if (state.shares >= 1) badges.push("🌸 ハッピーシェア");
  if (state.shares >= 3) badges.push("🌷 スマイル仲間づくり");
  if (state.shares >= 5) badges.push("🌟 スマイルアンバサダー");
  if (state.invitedBy) badges.push("💌 招待で参加");
  $("badges").innerHTML = badges.length
    ? badges.map((b) => `<span class="badge">${b}</span>`).join("")
    : `<span class="hint">まだバッジはありません。シェアすると届きます。</span>`;
  $("headerBadge").textContent = badges.length ? badges[badges.length - 1].split(" ")[0] : "";

  const box = $("themes");
  box.innerHTML = "";
  for (const t of THEMES) {
    const ok = t.unlock(state);
    const btn = document.createElement("button");
    btn.className = `theme-chip${state.theme === t.id ? " selected" : ""}`;
    btn.disabled = !ok;
    btn.title = ok ? t.name : `${t.need}で解放`;
    btn.innerHTML = `<span class="dot" style="background:${t.color}"></span>${t.name}${ok ? "" : " 🔒"}`;
    btn.addEventListener("click", () => { state.theme = t.id; save(); render(); });
    box.appendChild(btn);
  }
}

// 解放されたものを数えて、増えていたらお祝い
function celebrateIfNew(before, message) {
  const after = unlockedIds();
  const gained = THEMES.filter((t) => after.includes(t.id) && !before.includes(t.id));
  render();
  if (gained.length || message) {
    const parts = [message, gained.length ? `テーマ「${gained.map((t) => t.name).join("」「")}」が使えるようになりました` : ""];
    showBanner(parts.filter(Boolean).join(" "));
    confetti();
  }
}

function showBanner(text) {
  const el = $("shareBanner");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(showBanner.timer);
  showBanner.timer = setTimeout(() => (el.hidden = true), 6000);
}

function confetti() {
  const emojis = ["😊", "🌸", "✨", "💛", "🎉"];
  for (let i = 0; i < 28; i++) {
    const e = document.createElement("span");
    e.className = "confetti";
    e.textContent = emojis[i % emojis.length];
    e.style.left = `${Math.random() * 100}vw`;
    e.style.animationDelay = `${Math.random() * 0.6}s`;
    e.style.fontSize = `${16 + Math.random() * 18}px`;
    document.body.appendChild(e);
    setTimeout(() => e.remove(), 3200);
  }
}

async function share() {
  const before = unlockedIds();
  const text = "笑顔を見守ってくれるアプリ「Make Me Smile」😊 このリンクから始めると、ハッピーシェア特典がもらえるよ！";
  let shared = false;
  let copied = false;
  if (navigator.share) {
    try {
      await navigator.share({ title: "Make Me Smile", text, url: shareUrl() });
      shared = true;
    } catch (err) {
      if (err?.name === "AbortError") return; // キャンセル
    }
  }
  if (!shared) {
    try {
      await navigator.clipboard.writeText(`${text}\n${shareUrl()}`);
      shared = copied = true;
    } catch {
      window.prompt("このリンクを友達に送ってください", shareUrl());
      shared = true;
    }
  }
  state.shares += 1;
  save();
  celebrateIfNew(before, copied ? "リンクをコピーしました。友達に送ってね！ハッピーシェアありがとう！" : "ハッピーシェアありがとう！");
}

// 友達のリンクから開いたとき
function handleInvite() {
  const params = new URLSearchParams(location.search);
  const from = params.get("from");
  if (!from) return;
  params.delete("from");
  const clean = `${location.pathname}${params.toString() ? "?" + params : ""}${location.hash}`;
  history.replaceState(null, "", clean); // 再読み込みで二重に受け取らないよう URL から消す
  if (from === state.code || state.invitedBy) return; // 自分のリンク・受け取り済み
  const before = unlockedIds();
  state.invitedBy = from;
  state.theme = "sakura";
  save();
  celebrateIfNew(before, "💌 友達からのハッピーシェア！ようこそ。特典をプレゼントします。");
}

$("shareBtn").addEventListener("click", share);
render();
handleInvite();
