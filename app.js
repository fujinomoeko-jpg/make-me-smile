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
  smileVal: $("smileVal"), smileBar: $("smileBar"), smileMark: $("smileMark"), smileIdeal: $("smileIdeal"),
  browVal: $("browVal"), browBar: $("browBar"), browMark: $("browMark"), browIdeal: $("browIdeal"),
  mouthGain: $("mouthGain"), mouthGainOut: $("mouthGainOut"),
  browGain: $("browGain"), browGainOut: $("browGainOut"),
  smileLine: $("smileLine"), smileLineOut: $("smileLineOut"), smileLineLabel: $("smileLineLabel"),
  browLine: $("browLine"), browLineOut: $("browLineOut"),
  neutralBtn: $("neutralBtn"), idealBtn: $("idealBtn"), resetFaceBtn: $("resetFaceBtn"), faceInfo: $("faceInfo"),
  eyeVal: $("eyeVal"), eyeBar: $("eyeBar"), eyeMark: $("eyeMark"),
  eyeTh: $("eyeTh"), eyeThOut: $("eyeThOut"), todaySleepy: $("todaySleepy"),
  calibMsg: $("calibMsg"),
  alertSec: $("alertSec"), alertSecOut: $("alertSecOut"), awayTimer: $("awayTimer"),
  testNotifyBtn: $("testNotifyBtn"), notifyStatus: $("notifyStatus"), remindBanner: $("remindBanner"),
  notifyOn: $("notifyOn"), soundOn: $("soundOn"),
  sessionRate: $("sessionRate"), todayRate: $("todayRate"),
  todaySmile: $("todaySmile"), todayFrown: $("todayFrown"), week: $("week"),
};

// ---------- 設定 ----------
// 口角・眉間は「真顔 = 0」とした相対スコア（×100）で表示する。
//   スコア = (いまの値 − 真顔の値) × 感度 × 100
// 理想の表情を登録すると、そのスコアの smileLine% 以上で「笑顔」と判定する。
const NO_IDEAL_SMILE_LINE = 40; // 理想が未登録のときの笑顔ライン（スコア）
const defaults = {
  mouthGain: 4, browGain: 4,
  smileLine: 70, // 理想の何%で笑顔とみなすか
  browLine: 40, // このスコア以上で眉間のシワとみなす
  eyeTh: 0.5,
  neutral: null, // { mouth, brow, eye } 真顔の生の値
  ideal: null, // { mouth, brow, eye } 理想の表情の生の値
  alertSec: 300, // 理想の笑顔でない時間がこの秒数続いたら知らせる（5分）
  notifyOn: true, soundOn: true,
};
const settings = { ...defaults, ...loadJSON(SETTINGS_KEY, {}) };
if (settings.alertVersion !== 2) { settings.alertSec = 300; settings.alertVersion = 2; } // 旧版の1分設定を5分に
delete settings.smileTh; // 旧バージョンの設定
delete settings.browTh;

const base = () => settings.neutral ?? { mouth: 0, brow: 0 };
const mouthScore = (raw) => (raw - base().mouth) * settings.mouthGain * 100;
const browScore = (raw) => (raw - base().brow) * settings.browGain * 100;
const idealMouthScore = () => (settings.ideal ? mouthScore(settings.ideal.mouth) : null);
const idealBrowScore = () => (settings.ideal ? browScore(settings.ideal.brow) : null);
function smileTarget() {
  const ideal = idealMouthScore();
  return ideal && ideal > 0 ? ideal * (settings.smileLine / 100) : NO_IDEAL_SMILE_LINE;
}
const signed = (x) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(Math.round(x))}`;
const pos = (score) => `${50 + Math.max(-100, Math.min(100, score)) / 2}%`; // -100〜+100 をバー上の位置に
function drawSignedBar(bar, score) {
  const v = Math.max(-100, Math.min(100, score)) / 2;
  bar.style.left = `${v >= 0 ? 50 : 50 + v}%`;
  bar.style.width = `${Math.abs(v)}%`;
  bar.classList.toggle("negative", v < 0);
}

function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 保存できない環境では無視 */ }
}
function saveSettings() { saveJSON(SETTINGS_KEY, settings); }

function bindSettings() {
  const sync = () => {
    els.mouthGainOut.textContent = `×${settings.mouthGain}`;
    els.browGainOut.textContent = `×${settings.browGain}`;
    els.browLineOut.textContent = signed(settings.browLine);
    const hasIdeal = idealMouthScore() > 0;
    els.smileLineOut.textContent = hasIdeal
      ? `理想の${settings.smileLine}%（${signed(smileTarget())}）`
      : `${signed(NO_IDEAL_SMILE_LINE)}（理想未登録）`;
    els.smileLine.disabled = !hasIdeal;
    els.smileMark.style.left = pos(smileTarget());
    els.browMark.style.left = pos(settings.browLine);
    els.smileIdeal.hidden = els.browIdeal.hidden = !settings.ideal;
    if (settings.ideal) {
      els.smileIdeal.style.left = pos(idealMouthScore());
      els.browIdeal.style.left = pos(idealBrowScore());
    }
    els.faceInfo.textContent = [
      settings.neutral ? "真顔：登録済み" : "真顔：未登録（0 の位置は目安です）",
      settings.ideal ? `理想：登録済み（口角 ${signed(idealMouthScore())} / 眉間 ${signed(idealBrowScore())}）` : "理想：未登録",
    ].join("　");
    els.eyeThOut.textContent = settings.eyeTh.toFixed(2);
    els.eyeMark.style.left = `${settings.eyeTh * 100}%`;
    els.alertSecOut.textContent = settings.alertSec >= 60
      ? `${Math.floor(settings.alertSec / 60)}分${settings.alertSec % 60 ? (settings.alertSec % 60) + "秒" : ""}`
      : `${settings.alertSec}秒`;
  };
  for (const key of ["mouthGain", "browGain", "smileLine", "browLine"]) els[key].value = settings[key];
  els.eyeTh.value = settings.eyeTh;
  els.alertSec.value = settings.alertSec;
  els.notifyOn.checked = settings.notifyOn;
  els.soundOn.checked = settings.soundOn;
  for (const key of ["mouthGain", "browGain", "smileLine", "browLine", "eyeTh", "alertSec"]) {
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

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

// 画面の中にも大きく表示する（スマホでアプリを開いているときは、OSの通知が出ないことがあるため）
function showRemindBanner(title, body) {
  const el = els.remindBanner;
  el.innerHTML = `<div>${title}</div><div class="remind-body">${body}</div>`;
  el.hidden = false;
  clearTimeout(showRemindBanner.timer);
  showRemindBanner.timer = setTimeout(() => (el.hidden = true), 8000);
}

async function remind(title, body) {
  chime();
  navigator.vibrate?.([120, 80, 120]); // Android のみ振動
  showRemindBanner(title, body);
  if (!settings.notifyOn || !("Notification" in window) || Notification.permission !== "granted") return false;
  const options = { body, tag: "make-me-smile", renotify: true, silent: true };
  try {
    const reg = await swReady;
    if (reg) { await reg.showNotification(title, options); return true; }
  } catch { /* 下の方法にフォールバック */ }
  try {
    const n = new Notification(title, options);
    n.onclick = () => { window.focus(); n.close(); };
    return true;
  } catch { return false; }
}

// 通知が使えるかどうかを、端末ごとに分かりやすく表示する
function renderNotifyStatus() {
  let msg;
  if (!("Notification" in window)) {
    msg = isIOS && !isStandalone
      ? "📱 iPhone/iPad で通知を受け取るには、Safari の共有ボタン →「ホーム画面に追加」し、ホーム画面のアイコンから開いてください。いまは画面内の表示と音でお知らせします。"
      : "このブラウザは通知に対応していません。画面内の表示と音でお知らせします。";
  } else if (Notification.permission === "granted") {
    msg = "✅ 通知は許可されています。";
  } else if (Notification.permission === "denied") {
    msg = "🚫 通知がブロックされています。ブラウザ（スマホは端末の設定）でこのサイトの通知を許可してください。";
  } else {
    msg = "「通知をテスト」を押して、通知を許可してください。";
  }
  els.notifyStatus.textContent = msg;
}

async function testNotify() {
  audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
  audioCtx.resume?.();
  await requestNotifyPermission();
  renderNotifyStatus();
  const sent = await remind("😊 Make Me Smile", "通知のテストです。理想の笑顔でない時間が続くと、このように知らせます");
  if (!sent) renderNotifyStatus();
}

// ---------- 顔検出 ----------
let landmarker = null;
let stream = null;
let ticker = null;
let running = false;
let ema = null;
let lastTick = 0;
let lastSmileAt = 0;
let lastNeutralAlertAt = 0;
let noFaceSince = 0;
const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;
function renderAwayTimer(now) {
  if (!running) { els.awayTimer.textContent = "–"; return; }
  els.awayTimer.textContent = `${mmss(Math.max(0, now - lastSmileAt))} / ${mmss(settings.alertSec * 1000)}`;
}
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
    els.neutralBtn.disabled = els.idealBtn.disabled = false;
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
  els.neutralBtn.disabled = els.idealBtn.disabled = true;
  els.pipBtn.disabled = true;
  calib = null;
  closeMini();
  saveJSON(HISTORY_KEY, history);
  renderWeek();
  renderAwayTimer(Date.now());
  setState("idle");
}

function readScores(result) {
  const cats = result.faceBlendshapes?.[0]?.categories;
  if (!cats) return null;
  const get = (name) => cats.find((c) => c.categoryName === name)?.score ?? 0;
  return {
    // 口角：上がり − 下がり（口角が下がるとマイナス）
    mouth: (get("mouthSmileLeft") + get("mouthSmileRight") - get("mouthFrownLeft") - get("mouthFrownRight")) / 2,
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
    ema = null;
    // 顔が映っていない間はタイマーを止める（一瞬よそ見しても0に戻らない）。1分以上いなければリセット
    noFaceSince ||= now;
    lastSmileAt = now - noFaceSince > 60000 ? now : lastSmileAt + dt;
    renderAwayTimer(now);
    frownSince = 0;
    eyeLowSince = 0;
    return;
  }

  noFaceSince = 0;
  ema = ema ? Object.fromEntries(Object.keys(scores).map((k) => [k, ema[k] * 0.5 + scores[k] * 0.5])) : { ...scores };
  const mScore = mouthScore(ema.mouth);
  const bScore = browScore(ema.brow);
  const ideal = idealMouthScore();
  els.smileVal.textContent = ideal > 0
    ? `${signed(mScore)}（理想の${Math.round((mScore / ideal) * 100)}%）`
    : signed(mScore);
  els.browVal.textContent = signed(bScore);
  drawSignedBar(els.smileBar, mScore);
  drawSignedBar(els.browBar, bScore);
  els.eyeVal.textContent = ema.eye.toFixed(2);
  els.eyeBar.style.width = `${Math.max(Math.min(ema.eye, 1), 0) * 100}%`;

  if (calib) collectCalibration(scores, now);

  const frowning = bScore >= settings.browLine;
  const smiling = mScore >= smileTarget() && !frowning;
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
  renderAwayTimer(now);
  if (now - lastSmileAt >= alertMs && now - lastNeutralAlertAt >= alertMs) {
    lastNeutralAlertAt = now;
    remind(
      "😊 理想の笑顔を思い出して",
      settings.ideal
        ? `${els.alertSecOut.textContent}以上、理想の笑顔になっていません。口角をきゅっと上げてみましょう`
        : `${els.alertSecOut.textContent}以上、笑顔がありません。「理想の表情を登録」すると自分の理想を目標にできます`
    );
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

// ---------- 表情の登録（真顔 / 理想） ----------
const CAPTURE_MS = 3000;
function startCapture(kind) {
  calib = { kind, startedAt: Date.now(), samples: [] };
  els.neutralBtn.disabled = els.idealBtn.disabled = true;
  els.calibMsg.textContent = kind === "neutral"
    ? "力を抜いた真顔でカメラを見てください…（3秒）"
    : "あなたの理想の表情をキープしてください…（3秒）";
}
function collectCalibration(scores, now) {
  const elapsed = now - calib.startedAt;
  if (elapsed > 700) calib.samples.push(scores);
  if (elapsed >= CAPTURE_MS) finishCapture();
}
function finishCapture() {
  const { kind, samples } = calib;
  calib = null;
  els.neutralBtn.disabled = els.idealBtn.disabled = false;
  if (samples.length < 3) {
    els.calibMsg.textContent = "顔がうまく検出できませんでした。明るい場所でもう一度お試しください。";
    return;
  }
  const avg = (key) => samples.reduce((s, x) => s + x[key], 0) / samples.length;
  const face = { mouth: avg("mouth"), brow: avg("brow"), eye: avg("eye") };
  if (kind === "neutral") {
    settings.neutral = face;
    // 普段の目の開きの6割を下回ったら半目
    settings.eyeTh = round2(Math.min(Math.max(face.eye * 0.6, 0.1), 0.9));
    els.eyeTh.value = settings.eyeTh;
    els.calibMsg.textContent = "真顔を登録しました。いまの真顔が 0 になります。";
  } else {
    settings.ideal = face;
    const score = idealMouthScore();
    els.calibMsg.textContent = score > 5
      ? `理想の表情を登録しました（口角 ${signed(score)}）。★が目標です。`
      : "理想の表情を登録しましたが、口角が真顔とほとんど変わりません。もう少し口角を上げて登録し直すのがおすすめです。";
  }
  syncSettingsUI();
  saveSettings();
}
function resetFaces() {
  settings.neutral = settings.ideal = null;
  syncSettingsUI();
  saveSettings();
  els.calibMsg.textContent = "登録をリセットしました。";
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
els.neutralBtn.addEventListener("click", () => startCapture("neutral"));
els.idealBtn.addEventListener("click", () => startCapture("ideal"));
els.resetFaceBtn.addEventListener("click", resetFaces);
els.testNotifyBtn.addEventListener("click", testNotify);
els.notifyOn.addEventListener("change", () => setTimeout(renderNotifyStatus, 500));
renderNotifyStatus();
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
