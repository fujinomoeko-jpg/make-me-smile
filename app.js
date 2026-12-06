// Make Me Smile — カメラで表情を読み取り、笑顔（口角アップ）と眉間のシワをチェックする
// 顔の解析は MediaPipe Face Landmarker の blendshape（表情係数）を使用。すべて端末内で処理。
import {
  FaceLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const DETECT_INTERVAL_MS = 200; // 1秒に5回判定
const FROWN_ALERT_SEC = 15; // 眉間のシワがこの秒数続いたら知らせる
const SLEEPY_AFTER_SEC = 2; // まばたきと区別するため、目が細い状態がこの秒数続いたら半目とみなす
const SLEEPY_ALERT_SEC = 30; // 半目がこの秒数続いたら知らせる
const SETTINGS_KEY = "mms-settings";
const HISTORY_KEY = "mms-history";

const $ = (id) => document.getElementById(id);
let mini = null; // ミニ表示（PiP）の要素
let pipWindow = null;
const els = {
  video: $("video"), placeholder: $("placeholder"),
  status: $("status"), statusEmoji: $("statusEmoji"), statusText: $("statusText"),
  startBtn: $("startBtn"), stopBtn: $("stopBtn"), pipBtn: $("pipBtn"), loadMsg: $("loadMsg"),
  smileVal: $("smileVal"), smileBar: $("smileBar"), smileMark: $("smileMark"),
  browVal: $("browVal"), browBar: $("browBar"), browMark: $("browMark"),
  eyeVal: $("eyeVal"), eyeBar: $("eyeBar"), eyeMark: $("eyeMark"),
  eyeTh: $("eyeTh"), eyeThOut: $("eyeThOut"), todaySleepy: $("todaySleepy"),
  smileTh: $("smileTh"), smileThOut: $("smileThOut"),
  browTh: $("browTh"), browThOut: $("browThOut"),
  calibBtn: $("calibBtn"), calibMsg: $("calibMsg"),
  alertSec: $("alertSec"), alertSecOut: $("alertSecOut"),
  notifyOn: $("notifyOn"), soundOn: $("soundOn"),
  sessionRate: $("sessionRate"), todayRate: $("todayRate"),
  todaySmile: $("todaySmile"), todayFrown: $("todayFrown"), week: $("week"),
};

// ---------- 設定 ----------
const defaults = { smileTh: 0.35, browTh: 0.35, eyeTh: 0.5, alertSec: 60, notifyOn: true, soundOn: true };
const settings = { ...defaults, ...loadJSON(SETTINGS_KEY, {}) };

function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 保存できない環境では無視 */ }
}
function saveSettings() { saveJSON(SETTINGS_KEY, settings); }

function bindSettings() {
  const sync = () => {
    els.smileThOut.textContent = settings.smileTh.toFixed(2);
    els.browThOut.textContent = settings.browTh.toFixed(2);
    els.eyeThOut.textContent = settings.eyeTh.toFixed(2);
    els.eyeMark.style.left = `${settings.eyeTh * 100}%`;
    els.alertSecOut.textContent = settings.alertSec >= 60
      ? `${Math.floor(settings.alertSec / 60)}分${settings.alertSec % 60 ? (settings.alertSec % 60) + "秒" : ""}`
      : `${settings.alertSec}秒`;
    els.smileMark.style.left = `${settings.smileTh * 100}%`;
    els.browMark.style.left = `${settings.browTh * 100}%`;
  };
  els.smileTh.value = settings.smileTh;
  els.browTh.value = settings.browTh;
  els.eyeTh.value = settings.eyeTh;
  els.alertSec.value = settings.alertSec;
  els.notifyOn.checked = settings.notifyOn;
  els.soundOn.checked = settings.soundOn;
  for (const key of ["smileTh", "browTh", "eyeTh", "alertSec"]) {
    els[key].addEventListener("input", () => { settings[key] = Number(els[key].value); sync(); saveSettings(); });
  }
  for (const key of ["notifyOn", "soundOn"]) {
    els[key].addEventListener("change", () => {
      settings[key] = els[key].checked; saveSettings();
      if (key === "notifyOn" && settings.notifyOn) requestNotifyPermission();
    });
  }
  sync();
  return sync;
}
const syncSettingsUI = bindSettings();

// ---------- 記録（日ごと） ----------
const history = loadJSON(HISTORY_KEY, {});
const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
function today() {
  const k = todayKey();
  history[k] ??= { faceMs: 0, smileMs: 0, frownMs: 0 };
  history[k].sleepyMs ??= 0;
  return history[k];
}
const session = { faceMs: 0, smileMs: 0 };
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "–");
const fmtDur = (ms) => {
  const m = Math.floor(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`;
};

function renderStats() {
  const t = today();
  els.sessionRate.textContent = pct(session.smileMs, session.faceMs);
  els.todayRate.textContent = pct(t.smileMs, t.faceMs);
  els.todaySmile.textContent = fmtDur(t.smileMs);
  els.todayFrown.textContent = fmtDur(t.frownMs);
  els.todaySleepy.textContent = fmtDur(t.sleepyMs);
  if (mini) mini.rate.textContent = `今回の笑顔率 ${pct(session.smileMs, session.faceMs)}`;
}
function renderWeek() {
  els.week.innerHTML = "";
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const h = history[k];
    const rate = h && h.faceMs > 0 ? h.smileMs / h.faceMs : 0;
    const day = document.createElement("div");
    day.className = "day";
    day.innerHTML = `<span class="day-pct">${h && h.faceMs > 0 ? Math.round(rate * 100) + "%" : ""}</span>
      <div class="day-bar" style="height:${Math.max(rate * 80, 2)}%"></div>
      <span>${d.getMonth() + 1}/${d.getDate()}</span>`;
    els.week.appendChild(day);
  }
}
renderStats();
renderWeek();

// ---------- 状態表示 ----------
const STATES = {
  idle: { emoji: "💤", text: "「開始」を押してください", bg: "#f0e2cc" },
  noface: { emoji: "👀", text: "顔が見つかりません", bg: "#f0e2cc" },
  smile: { emoji: "😊", text: "いい笑顔！", bg: "#bfeed5" },
  neutral: { emoji: "🙂", text: "口角を少し上げてみよう", bg: "#fcefb4" },
  frown: { emoji: "😣", text: "眉間がこわばっています", bg: "#f8c9c6" },
  sleepy: { emoji: "😪", text: "目が半分閉じています", bg: "#c9def5" },
};
let currentState = "idle";
function setState(state) {
  if (state === currentState) return;
  currentState = state;
  const s = STATES[state];
  els.status.className = `status status-${state}`;
  els.statusEmoji.textContent = s.emoji;
  els.statusText.textContent = s.text;
  document.title = `${s.emoji} Make Me Smile`;
  if (mini) {
    mini.emoji.textContent = s.emoji;
    mini.text.textContent = s.text;
    mini.root.style.background = s.bg;
  }
}

// ---------- 通知・音 ----------
let audioCtx = null;
function chime() {
  if (!settings.soundOn || !audioCtx) return;
  const t0 = audioCtx.currentTime;
  [659.25, 880].forEach((freq, i) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0 + i * 0.15);
    gain.gain.linearRampToValueAtTime(0.2, t0 + i * 0.15 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + i * 0.15 + 0.4);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0 + i * 0.15);
    osc.stop(t0 + i * 0.15 + 0.45);
  });
}
async function requestNotifyPermission() {
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    try { await Notification.requestPermission(); } catch { /* ignore */ }
  }
}
// スマホ（Android Chrome / iPhone のホーム画面アプリ）はサービスワーカー経由でないと通知できない
const swReady = "serviceWorker" in navigator
  ? navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).catch(() => null)
  : Promise.resolve(null);

async function remind(title, body) {
  chime();
  navigator.vibrate?.([120, 80, 120]); // Android のみ振動
  if (!settings.notifyOn || !("Notification" in window) || Notification.permission !== "granted") return;
  const options = { body, tag: "make-me-smile", renotify: true, silent: true };
  try {
    const reg = await swReady;
    if (reg) return await reg.showNotification(title, options);
  } catch { /* 下の方法にフォールバック */ }
  try {
    const n = new Notification(title, options);
    n.onclick = () => { window.focus(); n.close(); };
  } catch { /* 通知非対応 */ }
}

// ---------- 顔検出 ----------
let landmarker = null;
let stream = null;
let ticker = null;
let running = false;
let ema = { smile: 0, brow: 0, eye: 1 };
let lastTick = 0;
let lastSmileAt = 0;
let lastNeutralAlertAt = 0;
let frownSince = 0;
let lastFrownAlertAt = 0;
let eyeLowSince = 0;
let lastSleepyAlertAt = 0;
let lastSaveAt = 0;
let calib = null;

async function loadLandmarker() {
  if (landmarker) return landmarker;
  els.loadMsg.textContent = "表情解析モデルを読み込み中…（初回は数秒かかります）";
  const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: "VIDEO",
    numFaces: 1,
    outputFaceBlendshapes: true,
  });
  try {
    landmarker = await FaceLandmarker.createFromOptions(fileset, opts("GPU"));
  } catch {
    landmarker = await FaceLandmarker.createFromOptions(fileset, opts("CPU"));
  }
  els.loadMsg.textContent = "";
  return landmarker;
}

// バックグラウンドのタブでもタイマーが止まりにくいよう、Worker で刻む
function createTicker(ms, fn) {
  try {
    const src = `setInterval(() => postMessage(0), ${ms});`;
    const worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
    worker.onmessage = fn;
    return { stop: () => worker.terminate() };
  } catch {
    const id = setInterval(fn, ms);
    return { stop: () => clearInterval(id) };
  }
}

async function start() {
  els.startBtn.disabled = true;
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    audioCtx.resume?.();
    if (settings.notifyOn) requestNotifyPermission();

    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    els.video.srcObject = stream;
    await els.video.play();
    els.placeholder.hidden = true;

    await loadLandmarker();

    running = true;
    const now = Date.now();
    lastTick = now;
    lastSmileAt = now;
    lastNeutralAlertAt = now;
    frownSince = 0;
    setState("noface");
    ticker = createTicker(DETECT_INTERVAL_MS, tick);
    els.stopBtn.disabled = false;
    els.calibBtn.disabled = false;
    els.pipBtn.disabled = false;
  } catch (err) {
    console.error(err);
    els.loadMsg.textContent = err?.name === "NotAllowedError"
      ? "カメラの使用が許可されませんでした。ブラウザの設定でカメラを許可してください。"
      : `開始できませんでした: ${err?.message || err}`;
    stop();
  }
}

function stop() {
  running = false;
  ticker?.stop();
  ticker = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  els.video.srcObject = null;
  els.placeholder.hidden = false;
  els.startBtn.disabled = false;
  els.stopBtn.disabled = true;
  els.calibBtn.disabled = true;
  els.pipBtn.disabled = true;
  calib = null;
  closeMini();
  saveJSON(HISTORY_KEY, history);
  renderWeek();
  setState("idle");
}

function readScores(result) {
  const cats = result.faceBlendshapes?.[0]?.categories;
  if (!cats) return null;
  const get = (name) => cats.find((c) => c.categoryName === name)?.score ?? 0;
  return {
    smile: (get("mouthSmileLeft") + get("mouthSmileRight")) / 2,
    brow: (get("browDownLeft") + get("browDownRight")) / 2,
    eye: 1 - (get("eyeBlinkLeft") + get("eyeBlinkRight")) / 2, // 1 = 全開, 0 = 閉じている
  };
}

function tick() {
  if (!running || !landmarker || els.video.readyState < 2) return;
  const now = Date.now();
  const dt = Math.min(now - lastTick, 2000);
  lastTick = now;

  let scores = null;
  try {
    scores = readScores(landmarker.detectForVideo(els.video, performance.now()));
  } catch (err) {
    console.warn(err);
  }

  if (!scores) {
    setState("noface");
    els.smileVal.textContent = els.browVal.textContent = els.eyeVal.textContent = "–";
    lastSmileAt = now; // 席を外している間はリマインドしない
    frownSince = 0;
    eyeLowSince = 0;
    return;
  }

  ema.smile = ema.smile * 0.5 + scores.smile * 0.5;
  ema.brow = ema.brow * 0.5 + scores.brow * 0.5;
  ema.eye = ema.eye * 0.5 + scores.eye * 0.5;
  els.smileVal.textContent = ema.smile.toFixed(2);
  els.browVal.textContent = ema.brow.toFixed(2);
  els.smileBar.style.width = `${Math.min(ema.smile, 1) * 100}%`;
  els.browBar.style.width = `${Math.min(ema.brow, 1) * 100}%`;
  els.eyeVal.textContent = ema.eye.toFixed(2);
  els.eyeBar.style.width = `${Math.max(Math.min(ema.eye, 1), 0) * 100}%`;

  if (calib) collectCalibration(scores, now);

  const frowning = ema.brow >= settings.browTh;
  const smiling = ema.smile >= settings.smileTh && !frowning;
  // 笑うと目が細くなるので、笑顔のときは半目とみなさない
  eyeLowSince = ema.eye < settings.eyeTh && !smiling ? (eyeLowSince || now) : 0;
  const sleepy = eyeLowSince > 0 && now - eyeLowSince >= SLEEPY_AFTER_SEC * 1000;
  setState(smiling ? "smile" : frowning ? "frown" : sleepy ? "sleepy" : "neutral");

  // 記録
  const t = today();
  t.faceMs += dt; session.faceMs += dt;
  if (smiling) { t.smileMs += dt; session.smileMs += dt; }
  if (frowning) t.frownMs += dt;
  if (sleepy) t.sleepyMs += dt;
  if (now - lastSaveAt > 5000) {
    lastSaveAt = now;
    saveJSON(HISTORY_KEY, history);
    renderStats();
  }

  // リマインド
  if (smiling) lastSmileAt = now;
  frownSince = frowning ? (frownSince || now) : 0;
  if (calib) return;
  const alertMs = settings.alertSec * 1000;
  if (now - lastSmileAt >= alertMs && now - lastNeutralAlertAt >= alertMs) {
    lastNeutralAlertAt = now;
    remind("😊 口角を上げてみよう", `${els.alertSecOut.textContent}ほど笑顔がありませんでした`);
  }
  if (frownSince && now - frownSince >= FROWN_ALERT_SEC * 1000 && now - lastFrownAlertAt >= 60000) {
    lastFrownAlertAt = now;
    remind("😌 眉間をゆるめて", "眉間にシワが寄っています。肩の力を抜いて深呼吸しましょう");
  }
  if (sleepy && now - eyeLowSince >= SLEEPY_ALERT_SEC * 1000 && now - lastSleepyAlertAt >= 60000) {
    lastSleepyAlertAt = now;
    remind("👀 目がお疲れかも", "まぶたが下がっています。遠くを見たり、少し休憩しましょう");
  }
}

// ---------- 自動調整 ----------
function startCalibration() {
  calib = { phase: "neutral", startedAt: Date.now(), neutral: [], smile: [] };
  els.calibBtn.disabled = true;
  els.calibMsg.textContent = "① 力を抜いた真顔でカメラを見てください…";
}
function collectCalibration(scores, now) {
  const elapsed = now - calib.startedAt;
  if (calib.phase === "neutral") {
    if (elapsed > 500) calib.neutral.push(scores);
    if (elapsed >= 2500) {
      calib.phase = "smile";
      calib.startedAt = now;
      els.calibMsg.textContent = "② にっこり笑顔をキープしてください…";
    }
  } else {
    if (elapsed > 800) calib.smile.push(scores);
    if (elapsed >= 2500) finishCalibration();
  }
}
function finishCalibration() {
  const avg = (arr, key) => arr.reduce((s, x) => s + x[key], 0) / Math.max(arr.length, 1);
  const n = calib.neutral, s = calib.smile;
  calib = null;
  els.calibBtn.disabled = false;
  if (n.length < 3 || s.length < 3) {
    els.calibMsg.textContent = "顔がうまく検出できませんでした。明るい場所でもう一度お試しください。";
    return;
  }
  const neutralSmile = avg(n, "smile");
  const bigSmile = avg(s, "smile");
  const neutralBrow = avg(n, "brow");
  const neutralEye = avg(n, "eye");
  if (bigSmile - neutralSmile < 0.1) {
    els.calibMsg.textContent = "真顔と笑顔の差が小さすぎました。もう少し大きく笑ってもう一度お試しください。";
    return;
  }
  // 真顔と笑顔の中間より少し真顔寄りを「笑顔」の基準にする
  settings.smileTh = round2(neutralSmile + (bigSmile - neutralSmile) * 0.4);
  settings.browTh = round2(Math.min(Math.max(neutralBrow + 0.2, 0.2), 0.9));
  // 普段の目の開きの6割を下回ったら半目
  settings.eyeTh = round2(Math.min(Math.max(neutralEye * 0.6, 0.1), 0.9));
  els.eyeTh.value = settings.eyeTh;
  els.smileTh.value = settings.smileTh;
  els.browTh.value = settings.browTh;
  syncSettingsUI();
  saveSettings();
  els.calibMsg.textContent = `調整しました（笑顔 ${settings.smileTh} / シワ ${settings.browTh} / 半目 ${settings.eyeTh}）`;
}
const round2 = (x) => Math.round(x * 100) / 100;

// ---------- ミニ表示（Picture-in-Picture） ----------
async function openMini() {
  if ("documentPictureInPicture" in window) {
    pipWindow = await window.documentPictureInPicture.requestWindow({ width: 220, height: 160 });
    const style = pipWindow.document.createElement("style");
    style.textContent = [...document.styleSheets]
      .flatMap((sheet) => { try { return [...sheet.cssRules].map((r) => r.cssText); } catch { return []; } })
      .join("\n");
    pipWindow.document.head.appendChild(style);
    pipWindow.document.body.style.margin = "0";
    const root = $("mini-template").firstElementChild.cloneNode(true);
    pipWindow.document.body.appendChild(root);
    mini = {
      root,
      emoji: root.querySelector(".mini-emoji"),
      text: root.querySelector(".mini-text"),
      rate: root.querySelector(".mini-rate"),
    };
    const s = STATES[currentState];
    mini.emoji.textContent = s.emoji;
    mini.text.textContent = s.text;
    root.style.background = s.bg;
    renderStats();
    pipWindow.addEventListener("pagehide", () => { mini = null; pipWindow = null; });
  } else if (document.pictureInPictureEnabled) {
    // Safari などは映像だけのピクチャ・イン・ピクチャ
    await els.video.requestPictureInPicture();
  } else {
    els.loadMsg.textContent = "このブラウザはミニ表示に対応していません。";
  }
}
function closeMini() {
  pipWindow?.close();
  pipWindow = null;
  mini = null;
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
}

// ---------- イベント ----------
els.startBtn.addEventListener("click", start);
els.stopBtn.addEventListener("click", stop);
els.calibBtn.addEventListener("click", startCalibration);
els.pipBtn.addEventListener("click", () => openMini().catch((e) => (els.loadMsg.textContent = `ミニ表示を開けませんでした: ${e.message}`)));
window.addEventListener("pagehide", () => saveJSON(HISTORY_KEY, history));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveJSON(HISTORY_KEY, history);
  else { renderStats(); renderWeek(); resumeCameraIfNeeded(); }
});

// スマホではアプリを切り替えるとカメラが止まるので、戻ってきたら自動で再開する
async function resumeCameraIfNeeded() {
  if (!running) return;
  const track = stream?.getVideoTracks()[0];
  if (track && track.readyState === "live" && !track.muted) {
    els.video.play().catch(() => {});
    return;
  }
  try {
    stream?.getTracks().forEach((t) => t.stop());
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    els.video.srcObject = stream;
    await els.video.play();
    lastTick = lastSmileAt = Date.now();
  } catch (err) {
    els.loadMsg.textContent = `カメラを再開できませんでした。「停止」→「開始」を押してください（${err?.message || err}）`;
  }
}

if (!navigator.mediaDevices?.getUserMedia) {
  els.startBtn.disabled = true;
  els.loadMsg.textContent = "このブラウザ（または http 接続）ではカメラを使えません。https か localhost で開いてください。";
}
