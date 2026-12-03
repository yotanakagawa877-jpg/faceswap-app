"use strict";
const $ = id => document.getElementById(id);
$("ver") && ($("ver").textContent = "v7");
const P = new URLSearchParams(location.search);
const LOCAL = P.has("local");                 // テスト用: ./models/ から読む
// GPUで落ちたことがあれば、次からはCPUで処理（設定で切り替え可）
let MODE = P.has("wasm") ? "wasm" : (localStorage.fsLiteMode || "auto");
(() => { const a = JSON.parse(localStorage.fsLiteLog || "[]");
  if (a.length && MODE === "auto" && a.some(l => l.includes("(webgpu)")) && a.some(l => l.includes("入れ替えボタン"))) {
    MODE = "wasm"; localStorage.fsLiteMode = "wasm"; localStorage.fsLiteAutoCPU = "1";
  } })();
const FORCE_WASM = MODE === "wasm";
const MODELS = {det: "det_10g.onnx", rec: "w600k_r50.fp16.onnx",
  swap0: "hyperswap_1b_256.q8.p0.onnx", swap1: "hyperswap_1b_256.q8.p1.onnx", swap2: "hyperswap_1b_256.q8.p2.onnx"};
const CACHE = "fs-lite-models-v3";
const ARC112 = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
const ARC128 = [[0.36167656, 0.40387734], [0.63696719, 0.40235469], [0.50019687, 0.56044219], [0.38710391, 0.72160547], [0.61507734, 0.72034453]];
let EP = "webgpu", GPUINFO = "";
// どこで落ちたか分かるように、手順を記録しておく（ページが落ちても残る）
function step(t) {
  const m = (performance.memory?.usedJSHeapSize ? ` JS:${Math.round(performance.memory.usedJSHeapSize / 1048576)}MB` : "");
  const line = new Date().toLocaleTimeString("ja-JP") + " " + t + m;
  if (LOCAL) console.log("STEP " + Date.now() / 1000 + " " + t);
  const a = JSON.parse(localStorage.fsLiteLog || "[]"); a.push(line); localStorage.fsLiteLog = JSON.stringify(a.slice(-30));
}
function stepDone() { localStorage.removeItem("fsLiteLog"); }
(() => { const a = JSON.parse(localStorage.fsLiteLog || "[]");
  if (a.length) { $("crashCard").hidden = false; $("crashLog").textContent = a.join("\n"); }
  $("crashClear").onclick = () => { stepDone(); $("crashCard").hidden = true; }; })();
ort.env.wasm.wasmPaths = new URL("ort/", location.href).href;

// ---------- AIデータの準備（GitHubの非公開の置き場から取り出してiPhoneに保存） ----------
const cfg = {tok: localStorage.fsTok || "", owner: localStorage.fsOwner || "", repo: localStorage.fsRepo || "faceswap-data"};
if (!cfg.tok && !LOCAL) $("tokBox").hidden = false;

async function ghRaw(path) {
  const r = await fetch(`https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${path}?ref=webmodels`,
    {headers: {Authorization: "Bearer " + cfg.tok, Accept: "application/vnd.github.raw"}, cache: "no-store"});
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r;
}
async function manifest() {
  if (LOCAL) return (await fetch("models/manifest.json")).json();
  return (await ghRaw("manifest.json")).json();
}
// 分割したデータを1つずつ直接保存する（メモリにためない＝ページが落ちない）
const partKey = (man, f, i) => `/m/${f}?${man.files[f].sha}&p=${i}`;
async function haveAll(man) {
  const c = await caches.open(CACHE);
  for (const f of Object.values(MODELS))
    for (let i = 0; i < man.files[f].parts.length; i++) if (!(await c.match(partKey(man, f, i)))) return false;
  return true;
}
async function download(onProg) {
  if (!cfg.tok && !LOCAL) {
    cfg.tok = $("tok").value.trim();
    if (!cfg.tok) throw new Error("トークンを入れてください");
  }
  if (!cfg.owner && !LOCAL) {
    const u = await (await fetch("https://api.github.com/user", {headers: {Authorization: "Bearer " + cfg.tok}})).json();
    if (!u.login) throw new Error("トークンが使えません");
    cfg.owner = u.login; localStorage.fsTok = cfg.tok; localStorage.fsOwner = cfg.owner;
  }
  navigator.storage?.persist?.().catch(() => {});
  for (const k of await caches.keys()) if (k.startsWith("fs-lite-models") && k !== CACHE) await caches.delete(k);   // 古い版を消して容量を空ける
  const man = await manifest();
  const c = await caches.open(CACHE);
  const total = Object.values(MODELS).reduce((a, f) => a + man.files[f].size, 0);
  let got = 0;
  for (const f of Object.values(MODELS)) {
    for (let i = 0; i < man.files[f].parts.length; i++) {
      const key = partKey(man, f, i);
      const hit = await c.match(key);
      if (hit) { got += +(hit.headers.get("X-Size") || 0); onProg(got / total); continue; }
      const p = man.files[f].parts[i];
      step(`DL ${p} 開始`);
      const r = LOCAL ? await fetch("models/" + p) : await ghRaw(p);
      let n = 0;
      const counter = new TransformStream({transform(chunk, ctl) { n += chunk.length; got += chunk.length; onProg(got / total); ctl.enqueue(chunk); }});
      const body = r.body.pipeThrough(counter);
      // いったん受け取り終わってから保存（途中で切れた不完全なデータを保存しない）
      const blob = await new Response(body).blob();
      if (blob.size !== n) throw new Error("ダウンロードが途中で切れました。もう一度押してください");
      step(`DL ${p} 受信済み ${n}`);
      await c.put(key, new Response(blob, {headers: {"Content-Type": "application/octet-stream", "X-Size": String(n)}}));
      step(`DL ${p} 保存済み`);
    }
  }
  step("DL 全部完了・古い版の削除");
  // 古い版を消す
  for (const req of await c.keys()) {
    const u = new URL(req.url); const name = u.pathname.split("/").pop();
    if (!Object.values(MODELS).includes(name) || !u.search.startsWith("?" + man.files[name].sha)) await c.delete(req);
  }
  return man;
}
async function modelBytes(name) {
  const man = JSON.parse(localStorage.fsLiteMan || "null") || await manifest();
  const f = MODELS[name], info = man.files[f], c = await caches.open(CACHE);
  if (!info) { localStorage.removeItem("fsLiteMan"); $("setupCard").hidden = false; throw new Error("AIデータが新しくなりました。上の「AIデータを準備する」をもう一度押してください"); }
  const out = new Uint8Array(info.size);   // 最初に1つだけ確保して、分割データを順に詰める
  let off = 0;
  for (let i = 0; i < info.parts.length; i++) {
    const r = await c.match(partKey(man, f, i));
    if (!r) throw new Error("AIデータがありません。先に「準備」をしてください");
    const b = new Uint8Array(await r.arrayBuffer());
    out.set(b, off); off += b.length;
  }
  if (off !== info.size) throw new Error("AIデータが壊れています。「準備」をやり直してください");
  return out;
}
const sessions = {};
async function session(name) {
  if (sessions[name]) return sessions[name];
  step(`${name} 読み込み開始`);
  const bytes = await modelBytes(name);
  step(`${name} 読み込み済み ${bytes.length}・AI準備開始(${EP})`);
  // 入れ替えAIは圧縮したまま使う（最適化で元の大きさに戻さない）。重みの並べ替えコピーも作らない
  const big = name.startsWith("swap");
  const opts = {executionProviders: EP === "webgpu" ? [{name: "webgpu", preferredLayout: "NCHW"}, "wasm"] : ["wasm"],
                graphOptimizationLevel: big ? "disabled" : "all", enableCpuMemArena: false, enableMemPattern: !big};
  let b = bytes;
  sessions[name] = await ort.InferenceSession.create(b, opts);
  b = null;
  step(`${name} AI準備完了`);
  return sessions[name];
}
async function release(name) { if (sessions[name]) { await sessions[name].release(); delete sessions[name]; } }

// ---------- 画像の基本処理 ----------
function canvas(w, h) { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
async function loadImage(file, maxSide = 2048) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = canvas(Math.round(bmp.width * s), Math.round(bmp.height * s));
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}
// 5点の対応から「回転・拡大・移動」を最小二乗で求める（OpenCV の estimateAffinePartial2D 相当）
function similarity(src, dst) {
  const n = src.length; let mx = 0, my = 0, mu = 0, mv = 0;
  for (let i = 0; i < n; i++) { mx += src[i][0]; my += src[i][1]; mu += dst[i][0]; mv += dst[i][1]; }
  mx /= n; my /= n; mu /= n; mv /= n;
  let sxx = 0, a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - mx, y = src[i][1] - my, u = dst[i][0] - mu, v = dst[i][1] - mv;
    sxx += x * x + y * y; a += x * u + y * v; b += x * v - y * u;
  }
  a /= sxx; b /= sxx;
  return [a, -b, mu - (a * mx - b * my), b, a, mv - (b * mx + a * my)];   // [m00 m01 m02 m10 m11 m12]
}
function invert(M) {
  const [a, b, c, d, e, f] = M, det = a * e - b * d;
  return [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det];
}
function warp(srcCanvas, M, size) {
  const c = canvas(size, size), g = c.getContext("2d");
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
  g.setTransform(M[0], M[3], M[1], M[4], M[2], M[5]);
  g.drawImage(srcCanvas, 0, 0);
  return c;
}
function toTensor(c, mean, std, x = 0, y = 0, w = c.width, h = c.height) {
  const d = c.getContext("2d").getImageData(x, y, w, h).data, n = w * h, t = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) { t[i] = (d[4 * i] - mean) / std; t[n + i] = (d[4 * i + 1] - mean) / std; t[2 * n + i] = (d[4 * i + 2] - mean) / std; }
  return t;
}

// ---------- 顔を見つける（SCRFD） ----------
async function detect(img) {
  const S = 640, sc = Math.min(S / img.width, S / img.height);
  const c = canvas(S, S), g = c.getContext("2d");
  g.fillStyle = "#000"; g.fillRect(0, 0, S, S);
  g.drawImage(img, 0, 0, Math.round(img.width * sc), Math.round(img.height * sc));
  const sess = await session("det");
  const out = await sess.run({[sess.inputNames[0]]: new ort.Tensor("float32", toTensor(c, 127.5, 128), [1, 3, S, S])});
  const names = sess.outputNames, faces = [];
  [8, 16, 32].forEach((st, k) => {
    const sco = out[names[k]].data, box = out[names[k + 3]].data, kps = out[names[k + 6]].data;
    const fw = S / st;
    for (let i = 0; i < sco.length; i++) {
      if (sco[i] < 0.5) continue;
      const loc = Math.floor(i / 2), cx = (loc % fw) * st, cy = Math.floor(loc / fw) * st;
      const b = [cx - box[4 * i] * st, cy - box[4 * i + 1] * st, cx + box[4 * i + 2] * st, cy + box[4 * i + 3] * st].map(v => v / sc);
      const p = []; for (let j = 0; j < 5; j++) p.push([(cx + kps[10 * i + 2 * j] * st) / sc, (cy + kps[10 * i + 2 * j + 1] * st) / sc]);
      faces.push({score: sco[i], box: b, kps: p});
    }
  });
  faces.sort((a, b) => b.score - a.score);
  const keep = [];
  const iou = (a, b) => { const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    const i = w * h; return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i); };
  for (const f of faces) if (keep.every(k => iou(k.box, f.box) < 0.4)) keep.push(f);
  return keep;
}
const area = f => (f.box[2] - f.box[0]) * (f.box[3] - f.box[1]);

// ---------- 本人の特徴（顔認識AIの数値） ----------
async function embed(img, face) {
  const c = warp(img, similarity(face.kps, ARC112), 112);
  const sess = await session("rec");
  const out = await sess.run({[sess.inputNames[0]]: new ort.Tensor("float32", toTensor(c, 127.5, 127.5), [1, 3, 112, 112])});
  const e = Float32Array.from(out[sess.outputNames[0]].data);
  const n = Math.hypot(...e); return e.map(v => v / n);
}

// ---------- 入れ替え（HyperSwap） ----------
function boxMask(size, blur = 0.3) {
  // 端をぼかした四角いマスク（Python版 box_mask と同じ考え方）
  const b = Math.floor(size * 0.5 * blur), a = Math.max(Math.floor(b / 2), 1), sig = Math.max(b * 0.25, 0.5);
  const m = new Float32Array(size * size);
  const edge = v => { const d = Math.min(v, size - 1 - v) - a + 0.5; return 0.5 * (1 + erf(d / (sig * Math.SQRT2))); };
  const e1 = new Float32Array(size); for (let i = 0; i < size; i++) e1[i] = edge(i);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) m[y * size + x] = e1[x] * e1[y];
  return m;
}
function erf(x) { const t = 1 / (1 + 0.3275911 * Math.abs(x)), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; }

async function swapOnce(img, face, emb, k) {
  const S = 256, size = S * k;
  const M = similarity(face.kps, ARC128.map(([x, y]) => [x * size, y * size]));
  const crop = warp(img, M, size);
  const cd = crop.getContext("2d").getImageData(0, 0, size, size).data;
  const outRGB = new Float32Array(size * size * 3), outM = new Float32Array(size * size);
  const man = JSON.parse(localStorage.fsLiteMan || "null") || await manifest();
  const pieces = man.swap_pieces;
  // 入れ替えAIを3つに分けて、1つずつ読み込んで計算→片付け（一度に使うメモリを約3分の1に）
  const feeds = [];
  for (let ti = 0; ti < k; ti++) for (let tj = 0; tj < k; tj++) {
    const n = S * S, t = new Float32Array(3 * n);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const p = 4 * ((y * k + ti) * size + (x * k + tj)), q = y * S + x;
      t[q] = cd[p] / 127.5 - 1; t[n + q] = cd[p + 1] / 127.5 - 1; t[2 * n + q] = cd[p + 2] / 127.5 - 1;
    }
    feeds.push({source: new ort.Tensor("float32", emb, [1, 512]), target: new ort.Tensor("float32", t, [1, 3, S, S])});
  }
  for (let pi = 0; pi < pieces.length; pi++) {
    const sess = await session("swap" + pi);
    for (let ti = 0; ti < feeds.length; ti++) {
      step(`計算 ${pi + 1}/${pieces.length}・タイル ${ti + 1}/${feeds.length}${GPUINFO}`);
      const f = feeds[ti], inp = {};
      for (const name of pieces[pi].in) inp[name] = f[name];
      const r = await sess.run(inp);
      for (const name of pieces[pi].out) f[name] = r[name];
      for (const name of pieces[pi].in) if (name !== "source" && !pieces.slice(pi + 1).some(pp => pp.in.includes(name))) delete f[name];
    }
    await release("swap" + pi);
  }
  for (let ti = 0; ti < k; ti++) for (let tj = 0; tj < k; tj++) {
    const f = feeds[ti * k + tj], o = f.output.data, mk = f.mask.data, n = S * S;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const q = y * S + x, P2 = (y * k + ti) * size + (x * k + tj);
      for (let ch = 0; ch < 3; ch++) outRGB[3 * P2 + ch] = Math.min(1, Math.max(0, o[ch * n + q] * 0.5 + 0.5)) * 255;
      outM[P2] = Math.min(1, Math.max(0, mk[q]));
    }
  }
  step("合成中");
  // 入れ替えた顔を、マスク付きで元の写真に戻す
  const bm = boxMask(size, 0.3);
  const pc = canvas(size, size), pg = pc.getContext("2d"), id = pg.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    id.data[4 * i] = outRGB[3 * i]; id.data[4 * i + 1] = outRGB[3 * i + 1]; id.data[4 * i + 2] = outRGB[3 * i + 2];
    id.data[4 * i + 3] = Math.round(255 * bm[i] * Math.sqrt(outM[i]));
  }
  pg.putImageData(id, 0, 0);
  const res = canvas(img.width, img.height), rg = res.getContext("2d");
  rg.drawImage(img, 0, 0);
  const IM = invert(M);
  rg.imageSmoothingEnabled = true; rg.imageSmoothingQuality = "high";
  rg.setTransform(IM[0], IM[3], IM[1], IM[4], IM[2], IM[5]);
  rg.drawImage(pc, 0, 0);
  return res;
}

// ---------- 画面 ----------
function bar(id, v) { const b = $(id); b.hidden = v == null; if (v != null) b.firstElementChild.style.width = (100 * v).toFixed(1) + "%"; }
function savedEmb() { try { const s = JSON.parse(localStorage.fsLiteEmb || "null"); return s && new Float32Array(s.e); } catch (e) { return null; } }
function showSaved() { const s = JSON.parse(localStorage.fsLiteEmb || "null"); $("srcSaved").textContent = s ? `登録済みの本人（写真${s.n}枚分）を使います。新しく選ぶと置き換わります。` : ""; }
showSaved();

$("src").onchange = () => { $("srcThumbs").innerHTML = ""; [...$("src").files].slice(0, 8).forEach(f => { const i = new Image(); i.src = URL.createObjectURL(f); $("srcThumbs").appendChild(i); }); };

$("dlBtn").onclick = async () => {
  localStorage.removeItem("fsLiteLog"); step("準備ボタン");
  $("dlBtn").disabled = true; bar("dlBar", 0);
  try {
    const man = await download(v => { bar("dlBar", v); $("dlMsg").textContent = `ダウンロード中… ${(100 * v).toFixed(0)}%`; });
    localStorage.fsLiteMan = JSON.stringify(man);
    stepDone();
    $("dlMsg").textContent = "準備OK。次からはダウンロード不要です。";
    $("setupCard").hidden = true;
  } catch (e) { $("dlMsg").textContent = "準備できませんでした: " + e.message; }
  $("dlBtn").disabled = false; bar("dlBar", null);
};
(async () => {
  try {
    let man = JSON.parse(localStorage.fsLiteMan || "null");
    if (man && (cfg.tok || LOCAL)) { try { const m2 = await manifest(); if (JSON.stringify(m2) !== JSON.stringify(man)) { man = null; $("dlMsg").textContent = "AIデータが新しくなりました。もう一度「準備」を押してください（変わった分だけダウンロードします）"; } } catch (e) {} }
    if (man && await haveAll(man)) $("setupCard").hidden = true;
  } catch (e) {}
  const gpu = "gpu" in navigator && await navigator.gpu.requestAdapter().catch(() => null);
  EP = gpu && !FORCE_WASM ? "webgpu" : "wasm";
  let info = "";
  if (gpu) { info = ` [f16:${gpu.features.has("shader-f16") ? "あり" : "なし"} buf:${Math.round(gpu.limits.maxBufferSize / 1048576)}MB bind:${Math.round(gpu.limits.maxStorageBufferBindingSize / 1048576)}MB]`; GPUINFO = info; }
  $("env").innerHTML = (EP === "webgpu" ? "GPU（WebGPU）で処理します" : "CPUで処理します（GPUより遅いが安定）") + info +
    `<br><label class="chk"><input type="checkbox" id="useCpu" ${FORCE_WASM ? "checked" : ""}> CPUで処理する</label>` +
    (localStorage.fsLiteAutoCPU ? "<br>前回GPUで落ちたため、自動でCPUに切り替えました。" : "");
  $("useCpu").onchange = e => { localStorage.fsLiteMode = e.target.checked ? "wasm" : "auto"; localStorage.removeItem("fsLiteAutoCPU"); location.reload(); };
})();

$("runBtn").onclick = async () => {
  localStorage.removeItem("fsLiteLog"); step("入れ替えボタン");
  const msg = $("msg"), t0 = performance.now();
  $("runBtn").disabled = true; $("result").innerHTML = ""; bar("runBar", 0);
  try {
    const tgtFile = $("tgt").files[0];
    if (!tgtFile) throw new Error("② 入れ替える写真を選んでください");
    let emb = savedEmb();
    const srcFiles = [...$("src").files];
    if (srcFiles.length) {
      msg.textContent = "本人の顔を読み取り中…"; const sum = new Float32Array(512); let n = 0;
      for (const f of srcFiles.slice(0, 5)) {
        const im = await loadImage(f, 1280); const fs = await detect(im);
        if (!fs.length) continue;
        const e = await embed(im, fs.sort((a, b) => area(b) - area(a))[0]);
        for (let i = 0; i < 512; i++) sum[i] += e[i]; n++;
        bar("runBar", 0.3 * n / Math.min(5, srcFiles.length));
      }
      if (!n) throw new Error("本人の写真から顔が見つかりませんでした");
      const nn = Math.hypot(...sum); emb = sum.map(v => v / nn);
      localStorage.fsLiteEmb = JSON.stringify({e: Array.from(emb), n});
      await release("rec");     // メモリ節約: 顔認識AIはもう使わない
      showSaved();
    }
    if (!emb) throw new Error("① 本人の写真を選んでください");
    msg.textContent = "入れ替える写真を分析中…"; bar("runBar", 0.35);
    let img = await loadImage(tgtFile, 2048);
    const fs = await detect(img);
    if (!fs.length) throw new Error("② の写真から顔が見つかりませんでした");
    const face = fs.sort((a, b) => area(b) - area(a))[0];
    const iod = Math.hypot(face.kps[1][0] - face.kps[0][0], face.kps[1][1] - face.kps[0][1]);
    const k = $("hq")?.checked ? Math.max(1, Math.min(2, Math.round(iod / 0.275 / 256))) : 1;   // 高画質ONで大きい顔は512
    if (k > 1) step("高画質(512)で処理");
    const passes = $("strong").checked ? 2 : 1;
    await release("det"); await release("rec");   // メモリ節約: 入れ替えAI（大きい）を読む前に他を片付ける
    for (let p = 0; p < passes; p++) {
      msg.textContent = `入れ替え中… ${p + 1}/${passes}（初回はGPUの準備で少し時間がかかります）`;
      bar("runBar", 0.4 + 0.55 * p / passes);
      step(`入れ替え ${p + 1}/${passes} 開始 (${k * 256}px)`);
      img = await swapOnce(img, face, emb, k);
    }
    bar("runBar", 1);
    stepDone();
    const blob = await new Promise(r => img.toBlob(r, "image/jpeg", 0.95));
    const url = URL.createObjectURL(blob);
    $("result").innerHTML = `<img src="${url}"><div class="row"><button id="saveBtn">写真を保存</button></div>`;
    $("saveBtn").onclick = async () => {
      const file = new File([blob], "faceswap.jpg", {type: "image/jpeg"});
      if (navigator.canShare?.({files: [file]})) await navigator.share({files: [file]}).catch(() => {});
      else { const a = document.createElement("a"); a.href = url; a.download = "faceswap.jpg"; a.click(); }
    };
    msg.textContent = `できました（${((performance.now() - t0) / 1000).toFixed(1)}秒・${k * 256}px・${EP === "webgpu" ? "GPU" : "CPU"}）`;
  } catch (e) { console.error(e); msg.textContent = "うまくいきませんでした: " + (e.message || e); }
  $("runBtn").disabled = false; setTimeout(() => bar("runBar", null), 800);
};
