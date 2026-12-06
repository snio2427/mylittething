/**
 * Mobile Screenshot Card Reader & Calibration Matcher (HTML5 Canvas + localStorage)
 * Uses normalized relative coordinates (0..1) and Rank+Suit NCC/RGB template matching.
 */
(function (global) {
  "use strict";

  const STORAGE_KEY = "poker_mobile_reader_profile_v1";
  const NORM_W = 36;
  const NORM_H = 48;
  const RANK_SPLIT_Y = 25;

  const SLOT_KEYS = ["hero_0", "hero_1", "board_0", "board_1", "board_2", "board_3", "board_4"];
  const SLOT_LABELS_ZH = {
    hero_0: "Hero 手牌 #1",
    hero_1: "Hero 手牌 #2",
    board_0: "翻牌 F1",
    board_1: "翻牌 F2",
    board_2: "翻牌 F3",
    board_3: "轉牌 Turn",
    board_4: "河牌 River",
  };

  function defaultProfile() {
    return {
      threshold: 0.72,
      regions: {},        // slotKey -> { rx, ry, rw, rh } in 0..1
      cardTemplates: {},  // "As" -> number[] (NORM_H * NORM_W * 3)
      rankTemplates: {},  // "A"  -> number[] (RANK_SPLIT_Y * NORM_W)
      suitTemplates: {},  // "s"  -> number[] ((NORM_H - RANK_SPLIT_Y) * NORM_W * 3)
      emptyTemplates: {}, // slotKey -> number[]
    };
  }

  function loadProfile() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultProfile();
      const parsed = JSON.parse(raw);
      return { ...defaultProfile(), ...parsed };
    } catch (_e) {
      return defaultProfile();
    }
  }

  function saveProfile(profile) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
      return true;
    } catch (_e) {
      return false;
    }
  }

  function extractNormalizedPatch(imgOrCanvas, reg) {
    const sw = imgOrCanvas.naturalWidth || imgOrCanvas.width;
    const sh = imgOrCanvas.naturalHeight || imgOrCanvas.height;
    const sx = Math.max(0, Math.round(reg.rx * sw));
    const sy = Math.max(0, Math.round(reg.ry * sh));
    const w = Math.max(4, Math.round(reg.rw * sw));
    const h = Math.max(4, Math.round(reg.rh * sh));

    const off = document.createElement("canvas");
    off.width = NORM_W;
    off.height = NORM_H;
    const ctx = off.getContext("2d");
    ctx.drawImage(imgOrCanvas, sx, sy, w, h, 0, 0, NORM_W, NORM_H);
    const data = ctx.getImageData(0, 0, NORM_W, NORM_H).data;

    const rgb = new Array(NORM_W * NORM_H * 3);
    for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
      rgb[j] = data[i] / 255;
      rgb[j + 1] = data[i + 1] / 255;
      rgb[j + 2] = data[i + 2] / 255;
    }
    return { rgb, previewCanvas: off };
  }

  function toGray(rgb, startPx, endPx) {
    const n = endPx - startPx;
    const out = new Array(n);
    for (let p = 0; p < n; p++) {
      const i = (startPx + p) * 3;
      out[p] = 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2];
    }
    return out;
  }

  function ncc(a, b) {
    const n = a.length;
    let ma = 0, mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < n; i++) {
      const xa = a[i] - ma;
      const xb = b[i] - mb;
      num += xa * xb;
      da += xa * xa;
      db += xb * xb;
    }
    const denom = Math.sqrt(da * db);
    if (denom < 1e-6) return 1 - Math.min(1, Math.abs(ma - mb));
    return num / denom;
  }

  function colorSim(a, b) {
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
    return Math.max(0, 1 - (diff / a.length) * 1.8);
  }

  function stdDev(arr) {
    let m = 0;
    for (let i = 0; i < arr.length; i++) m += arr[i];
    m /= arr.length;
    let v = 0;
    for (let i = 0; i < arr.length; i++) { const d = arr[i] - m; v += d * d; }
    return Math.sqrt(v / arr.length);
  }

  function recordSample(profile, slotKey, rgb, cardStr, isEmpty) {
    if (isEmpty) {
      profile.emptyTemplates[slotKey] = rgb;
      return;
    }
    if (!cardStr) return;
    const c = global.PokerEngine.cardFromStr(cardStr);
    const canon = global.PokerEngine.cardToStr(c);
    const rCh = canon[0], sCh = canon[1];
    profile.cardTemplates[canon] = rgb;
    profile.rankTemplates[rCh] = toGray(rgb, 0, RANK_SPLIT_Y * NORM_W);
    profile.suitTemplates[sCh] = rgb.slice(RANK_SPLIT_Y * NORM_W * 3);
  }

  function matchSlot(profile, slotKey, rgb) {
    const totalPx = NORM_W * NORM_H;
    const gray = toGray(rgb, 0, totalPx);

    if (profile.emptyTemplates[slotKey]) {
      const emp = profile.emptyTemplates[slotKey];
      const sc = 0.65 * ncc(rgb, emp) + 0.35 * colorSim(rgb, emp);
      if (sc >= 0.90) return { slotKey, card: null, cardStr: null, confidence: sc, method: "empty" };
    }
    if (stdDev(gray) < 0.045) {
      return { slotKey, card: null, cardStr: null, confidence: 0.9, method: "empty" };
    }

    let bestLabel = null, bestExact = -1;
    for (const [label, tpl] of Object.entries(profile.cardTemplates)) {
      const shape = ncc(gray, toGray(tpl, 0, totalPx));
      const col = colorSim(rgb, tpl);
      const sc = 0.72 * shape + 0.28 * col;
      if (sc > bestExact) { bestExact = sc; bestLabel = label; }
    }

    const thresh = profile.threshold || 0.72;
    if (bestLabel && bestExact >= Math.max(0.86, thresh)) {
      return {
        slotKey,
        card: global.PokerEngine.cardFromStr(bestLabel),
        cardStr: bestLabel,
        confidence: bestExact,
        method: "exact",
      };
    }

    const upperGray = gray.slice(0, RANK_SPLIT_Y * NORM_W);
    let bestRank = null, bestRankSc = -1;
    for (const [rCh, rTpl] of Object.entries(profile.rankTemplates)) {
      const sc = ncc(upperGray, rTpl);
      if (sc > bestRankSc) { bestRankSc = sc; bestRank = rCh; }
    }

    const lowerRgb = rgb.slice(RANK_SPLIT_Y * NORM_W * 3);
    const lowerGray = gray.slice(RANK_SPLIT_Y * NORM_W);
    const lowerPx = (NORM_H - RANK_SPLIT_Y) * NORM_W;
    let bestSuit = null, bestSuitSc = -1;
    for (const [sCh, sTpl] of Object.entries(profile.suitTemplates)) {
      const shape = ncc(lowerGray, toGray(sTpl, 0, lowerPx));
      const col = colorSim(lowerRgb, sTpl);
      const sc = 0.68 * shape + 0.32 * col;
      if (sc > bestSuitSc) { bestSuitSc = sc; bestSuit = sCh; }
    }

    if (bestRank && bestSuit) {
      const comboSc = 0.55 * bestRankSc + 0.45 * bestSuitSc;
      if (comboSc >= thresh) {
        const lbl = bestRank + bestSuit;
        return {
          slotKey,
          card: global.PokerEngine.cardFromStr(lbl),
          cardStr: lbl,
          confidence: comboSc,
          method: "rank+suit",
        };
      }
    }

    if (bestLabel && bestExact >= thresh) {
      return {
        slotKey,
        card: global.PokerEngine.cardFromStr(bestLabel),
        cardStr: bestLabel,
        confidence: bestExact,
        method: "exact",
      };
    }

    return { slotKey, card: null, cardStr: null, confidence: Math.max(0, bestExact), method: "unknown" };
  }

  function matchImage(profile, imgOrCanvas) {
    const raw = {};
    const previews = {};
    for (const sk of SLOT_KEYS) {
      const reg = profile.regions[sk];
      if (!reg) continue;
      const { rgb, previewCanvas } = extractNormalizedPatch(imgOrCanvas, reg);
      previews[sk] = { rgb, previewCanvas };
      raw[sk] = matchSlot(profile, sk, rgb);
    }

    // Deduplicate identical card predictions
    const seen = new Set();
    const sorted = Object.values(raw).sort((a, b) => b.confidence - a.confidence);
    for (const res of sorted) {
      if (res.card === null) continue;
      if (seen.has(res.card)) {
        res.card = null;
        res.cardStr = null;
        res.method = "unknown";
      } else {
        seen.add(res.card);
      }
    }
    return { results: raw, previews };
  }

  global.MobileScreenshotReader = {
    SLOT_KEYS,
    SLOT_LABELS_ZH,
    loadProfile,
    saveProfile,
    defaultProfile,
    extractNormalizedPatch,
    recordSample,
    matchImage,
  };
})(window);
