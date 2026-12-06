/**
 * Pure JavaScript Texas Hold'em Poker Engine (Zero external dependencies)
 * Mirrors the Python poker_engine: bitmask 5-7 card evaluator, 169 ranges,
 * Exact + Monte Carlo equity, Outs, Cash-Game EV recommender, and Win % Tree.
 */
(function (global) {
  "use strict";

  const RANK_CHARS = "23456789TJQKA";
  const SUIT_CHARS = "shdc";
  const RANK_DISPLAY = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
  const SUIT_SYMBOLS = ["♠", "♥", "♦", "♣"];
  const MATRIX_RANKS = "AKQJT98765432";

  const HAND_CATEGORY_NAMES_ZH = [
    "高牌",
    "一對",
    "兩對",
    "三條",
    "順子",
    "同花",
    "葫蘆",
    "鐵支 (四條)",
    "同花順",
  ];

  const POSITIONS_BY_COUNT = {
    2: ["BTN/SB", "BB"],
    3: ["BTN", "SB", "BB"],
    4: ["CO", "BTN", "SB", "BB"],
    5: ["HJ", "CO", "BTN", "SB", "BB"],
    6: ["UTG", "HJ", "CO", "BTN", "SB", "BB"],
    7: ["UTG", "MP", "HJ", "CO", "BTN", "SB", "BB"],
    8: ["UTG", "UTG+1", "MP", "HJ", "CO", "BTN", "SB", "BB"],
    9: ["UTG", "UTG+1", "UTG+2", "MP", "HJ", "CO", "BTN", "SB", "BB"],
  };

  // Precomputed 13-bit lookup tables (0..8191)
  const TABLE_SIZE = 1 << 13;
  const POP13 = new Uint8Array(TABLE_SIZE);
  const HIGHEST_BIT = new Int8Array(TABLE_SIZE);
  const STRAIGHT_HIGH = new Int8Array(TABLE_SIZE);
  const TOP2_SCORE = new Int32Array(TABLE_SIZE);
  const TOP3_SCORE = new Int32Array(TABLE_SIZE);
  const TOP5_SCORE = new Int32Array(TABLE_SIZE);

  function computeStraightHigh(mask) {
    for (let high = 12; high >= 4; high--) {
      const seq = 0b11111 << (high - 4);
      if ((mask & seq) === seq) return high;
    }
    if ((mask & 0b1000000001111) === 0b1000000001111) return 3;
    return -1;
  }

  function computeTopK(mask, k) {
    let score = 0;
    let rem = mask;
    for (let i = 0; i < k; i++) {
      if (rem === 0) {
        score <<= 4;
        continue;
      }
      const hi = HIGHEST_BIT[rem];
      score = (score << 4) | hi;
      rem ^= 1 << hi;
    }
    return score;
  }

  for (let m = 0; m < TABLE_SIZE; m++) {
    let cnt = 0;
    let hi = -1;
    let t = m;
    for (let b = 0; b < 13; b++) {
      if (t & 1) {
        cnt++;
        hi = b;
      }
      t >>= 1;
    }
    POP13[m] = cnt;
    HIGHEST_BIT[m] = hi;
    STRAIGHT_HIGH[m] = computeStraightHigh(m);
  }
  for (let m = 0; m < TABLE_SIZE; m++) {
    TOP2_SCORE[m] = computeTopK(m, 2);
    TOP3_SCORE[m] = computeTopK(m, 3);
    TOP5_SCORE[m] = computeTopK(m, 5);
  }

  const CAT_SHIFT = 20;

  function evaluateCards(cards) {
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      const bit = 1 << (c >> 2);
      const suit = c & 3;
      if (suit === 0) s0 |= bit;
      else if (suit === 1) s1 |= bit;
      else if (suit === 2) s2 |= bit;
      else s3 |= bit;
    }

    // 1. Flush / Straight Flush
    const suits = [s0, s1, s2, s3];
    for (let i = 0; i < 4; i++) {
      const sm = suits[i];
      if (POP13[sm] >= 5) {
        const sf = STRAIGHT_HIGH[sm];
        if (sf >= 0) return (8 << CAT_SHIFT) | sf;
        return (5 << CAT_SHIFT) | TOP5_SCORE[sm];
      }
    }

    const allRanks = s0 | s1 | s2 | s3;

    // 2. Quads
    const quads = s0 & s1 & s2 & s3;
    if (quads) {
      return (7 << CAT_SHIFT) | (HIGHEST_BIT[quads] << 4) | HIGHEST_BIT[allRanks ^ quads];
    }

    // 3. Multiplicity
    const atLeast2 = (s0 & s1) | (s0 & s2) | (s0 & s3) | (s1 & s2) | (s1 & s3) | (s2 & s3);
    const odd = s0 ^ s1 ^ s2 ^ s3;
    const exact3 = odd & atLeast2;
    const exact2 = atLeast2 & ~exact3;

    // 4. Full House
    if (exact3) {
      const t1 = HIGHEST_BIT[exact3];
      const pairCand = (exact3 ^ (1 << t1)) | exact2;
      if (pairCand) {
        return (6 << CAT_SHIFT) | (t1 << 4) | HIGHEST_BIT[pairCand];
      }
    }

    // 5. Straight
    const st = STRAIGHT_HIGH[allRanks];
    if (st >= 0) return (4 << CAT_SHIFT) | st;

    // 6. Trips
    if (exact3) {
      const t1 = HIGHEST_BIT[exact3];
      const exact1 = odd & ~exact3;
      return (3 << CAT_SHIFT) | (t1 << 8) | TOP2_SCORE[exact1];
    }

    // 7. Two Pair / One Pair
    if (exact2) {
      const p1 = HIGHEST_BIT[exact2];
      const remPairs = exact2 ^ (1 << p1);
      if (remPairs) {
        const p2 = HIGHEST_BIT[remPairs];
        const kicker = HIGHEST_BIT[allRanks ^ (1 << p1) ^ (1 << p2)];
        return (2 << CAT_SHIFT) | (p1 << 8) | (p2 << 4) | kicker;
      }
      return (1 << CAT_SHIFT) | (p1 << 12) | TOP3_SCORE[odd];
    }

    // 8. High Card
    return TOP5_SCORE[allRanks];
  }

  function scoreCategory(score) {
    return score >> CAT_SHIFT;
  }

  function cardFromStr(text) {
    const s = text.trim();
    let rCh, sCh;
    if (s.length === 3 && s.slice(0, 2) === "10") {
      rCh = "T";
      sCh = s[2].toLowerCase();
    } else if (s.length === 2) {
      rCh = s[0].toUpperCase();
      sCh = s[1].toLowerCase();
    } else {
      throw new Error("Invalid card: " + text);
    }
    const r = RANK_CHARS.indexOf(rCh);
    const st = SUIT_CHARS.indexOf(sCh);
    if (r < 0 || st < 0) throw new Error("Invalid card: " + text);
    return (r << 2) | st;
  }

  function cardToStr(c) {
    return RANK_CHARS[c >> 2] + SUIT_CHARS[c & 3];
  }

  function cardToPretty(c) {
    return RANK_DISPLAY[c >> 2] + SUIT_SYMBOLS[c & 3];
  }

  function parseCards(text) {
    const cleaned = (text || "").trim();
    if (!cleaned) return [];
    return cleaned.split(/\s+/).map(cardFromStr);
  }

  // Canonical 169 hands
  function canonicalHandName(row, col) {
    const r1 = MATRIX_RANKS[row];
    const r2 = MATRIX_RANKS[col];
    if (row === col) return r1 + r2;
    if (row < col) return r1 + r2 + "s";
    return r2 + r1 + "o";
  }

  const CANONICAL_HANDS = [];
  for (let r = 0; r < 13; r++) {
    for (let c = 0; c < 13; c++) {
      CANONICAL_HANDS.push(canonicalHandName(r, c));
    }
  }

  const HAND_RANKING_169 = [
    "AA","KK","QQ","JJ","AKs","TT","AQs","AJs","KQs","AKo",
    "99","ATs","KJs","QJs","JTs","AQo","88","KTs","QTs","A9s",
    "AJo","KQo","T9s","77","A8s","K9s","Q9s","J9s","A5s","ATo",
    "KJo","98s","A7s","A4s","66","QJo","K8s","A6s","A3s","T8s",
    "87s","KTo","J8s","Q8s","A2s","55","97s","JTo","QTo","K7s",
    "76s","K6s","A9o","T7s","86s","K5s","44","65s","Q7s","J7s",
    "K4s","K9o","Q9o","A8o","54s","96s","T9o","K3s","75s","33",
    "Q6s","J9o","K2s","64s","A5o","A7o","Q5s","85s","22","T6s",
    "Q4s","53s","A4o","98o","J6s","74s","A6o","Q3s","43s","J5s",
    "87o","A3o","T8o","Q2s","63s","95s","J4s","A2o","52s","K8o",
    "J3s","84s","76o","J2s","T5s","Q8o","J8o","97o","42s","73s",
    "K7o","T4s","65o","T3s","62s","86o","94s","K6o","T2s","32s",
    "54o","93s","K5o","92s","75o","83s","T7o","96o","K4o","Q7o",
    "82s","64o","J7o","K3o","Q6o","72s","85o","53o","K2o","Q5o",
    "T6o","74o","Q4o","43o","J6o","63o","95o","Q3o","52o","J5o",
    "84o","Q2o","J4o","42o","T5o","73o","J3o","94o","62o","T4o",
    "J2o","32o","83o","T3o","93o","72o","T2o","92o","82o"
  ];

  const HAND_STRENGTH_IDX = {};
  HAND_RANKING_169.forEach((h, i) => { HAND_STRENGTH_IDX[h] = i; });

  function comboCountForHand(h) {
    if (h.length === 2) return 6;
    return h[2] === "s" ? 4 : 12;
  }

  function topPercentMatrix(pct) {
    if (pct <= 0) return [];
    if (pct >= 100) return CANONICAL_HANDS.slice();
    const target = 1326 * (pct / 100);
    let acc = 0;
    const out = [];
    for (const h of HAND_RANKING_169) {
      out.push(h);
      acc += comboCountForHand(h);
      if (acc >= target) break;
    }
    return out;
  }

  const RANGE_PRESETS = {
    ANY: { key: "ANY", nameZh: "隨機手牌 (100%)", defaultFold: 42, hands: CANONICAL_HANDS.slice() },
    FISH: { key: "FISH", nameZh: "跟注站 / 鬆弱 (~45%)", defaultFold: 28, hands: topPercentMatrix(45) },
    LAG: { key: "LAG", nameZh: "鬆兇型 LAG (~28%)", defaultFold: 44, hands: topPercentMatrix(28) },
    TAG: { key: "TAG", nameZh: "緊兇型 TAG (~18%)", defaultFold: 48, hands: topPercentMatrix(18) },
    NIT: { key: "NIT", nameZh: "極緊 / 岩石 (~9%)", defaultFold: 56, hands: topPercentMatrix(9) },
    THREE_BET: {
      key: "THREE_BET",
      nameZh: "3-Bet 強範圍 (~7%)",
      defaultFold: 38,
      hands: ["AA","KK","QQ","JJ","TT","99","AKs","AQs","AJs","ATs","KQs","KJs","QJs","A5s","A4s","AKo","AQo"],
    },
  };

  function handToCanonical(c1, c2) {
    let r1 = c1 >> 2, s1 = c1 & 3;
    let r2 = c2 >> 2, s2 = c2 & 3;
    if (r1 === r2) return RANK_CHARS[r1] + RANK_CHARS[r1];
    if (r1 < r2) { const tmp = r1; r1 = r2; r2 = tmp; }
    return RANK_CHARS[r1] + RANK_CHARS[r2] + (s1 === s2 ? "s" : "o");
  }

  function comboStrengthPercentile(c1, c2) {
    const idx = HAND_STRENGTH_IDX[handToCanonical(c1, c2)];
    return ((idx === undefined ? 168 : idx) / 168) * 100;
  }

  function expandRangeCombos(hands, deadSet) {
    const result = [];
    const seen = new Set();
    for (const h of hands) {
      const r1 = RANK_CHARS.indexOf(h[0]);
      const r2 = RANK_CHARS.indexOf(h[1]);
      if (h.length === 2) {
        for (let s1 = 0; s1 < 4; s1++) {
          for (let s2 = s1 + 1; s2 < 4; s2++) {
            const c1 = (r1 << 2) | s1;
            const c2 = (r2 << 2) | s2;
            if (deadSet.has(c1) || deadSet.has(c2)) continue;
            const key = c1 < c2 ? c1 * 52 + c2 : c2 * 52 + c1;
            if (!seen.has(key)) { seen.add(key); result.push([c1, c2]); }
          }
        }
      } else if (h[2] === "s") {
        for (let s = 0; s < 4; s++) {
          const c1 = (r1 << 2) | s;
          const c2 = (r2 << 2) | s;
          if (deadSet.has(c1) || deadSet.has(c2)) continue;
          const key = c1 < c2 ? c1 * 52 + c2 : c2 * 52 + c1;
          if (!seen.has(key)) { seen.add(key); result.push([c1, c2]); }
        }
      } else {
        for (let s1 = 0; s1 < 4; s1++) {
          for (let s2 = 0; s2 < 4; s2++) {
            if (s1 === s2) continue;
            const c1 = (r1 << 2) | s1;
            const c2 = (r2 << 2) | s2;
            if (deadSet.has(c1) || deadSet.has(c2)) continue;
            const key = c1 < c2 ? c1 * 52 + c2 : c2 * 52 + c1;
            if (!seen.has(key)) { seen.add(key); result.push([c1, c2]); }
          }
        }
      }
    }
    return result;
  }

  function filterContinuingRange(combos, boardCards, continueFrac) {
    if (!combos.length) return [];
    const frac = Math.max(0.05, Math.min(1.0, continueFrac));
    const keepN = Math.max(1, Math.round(combos.length * frac));
    if (keepN >= combos.length) return combos.slice();

    if (boardCards.length === 5) {
      return combos
        .slice()
        .sort((a, b) => {
          const sa = evaluateCards([a[0], a[1], ...boardCards]);
          const sb = evaluateCards([b[0], b[1], ...boardCards]);
          if (sb !== sa) return sb - sa;
          return comboStrengthPercentile(a[0], a[1]) - comboStrengthPercentile(b[0], b[1]);
        })
        .slice(0, keepN);
    }

    if (boardCards.length >= 3) {
      const bRanks = boardCards.map(c => c >> 2);
      const bSuits = boardCards.map(c => c & 3);
      const suitCnt = [0, 0, 0, 0];
      bSuits.forEach(s => { suitCnt[s]++; });

      const scoreCombo = (cb) => {
        const c1 = cb[0], c2 = cb[1];
        const r1 = c1 >> 2, s1 = c1 & 3;
        const r2 = c2 >> 2, s2 = c2 & 3;
        let sc = 100 - comboStrengthPercentile(c1, c2);
        if (r1 === r2) {
          sc += 65 + r1 * 2.5;
          if (bRanks.includes(r1)) sc += 120;
        }
        if (bRanks.includes(r1)) sc += 55 + r1 * 1.5;
        if (bRanks.includes(r2)) sc += 45 + r2 * 1.2;
        if (s1 === s2 && suitCnt[s1] >= 2) sc += 38;
        else if (suitCnt[s1] >= 3 || suitCnt[s2] >= 3) sc += 18;
        return sc;
      };
      return combos.slice().sort((a, b) => scoreCombo(b) - scoreCombo(a)).slice(0, keepN);
    }

    return combos
      .slice()
      .sort((a, b) => comboStrengthPercentile(a[0], a[1]) - comboStrengthPercentile(b[0], b[1]))
      .slice(0, keepN);
  }

  function analyzeOuts(heroCards, boardCards) {
    if (heroCards.length !== 2 || (boardCards.length !== 3 && boardCards.length !== 4)) {
      return null;
    }
    const used = new Set([...heroCards, ...boardCards]);
    const rem = [];
    for (let c = 0; c < 52; c++) if (!used.has(c)) rem.push(c);
    const remCount = rem.length;
    if (!remCount) return null;

    const heroRanks = new Set(heroCards.map(c => c >> 2));
    const curScore = evaluateCards([...heroCards, ...boardCards]);
    const curCat = scoreCategory(curScore);
    const byLabel = {};
    const outCards = [];

    for (const nxt of rem) {
      const nxtRank = nxt >> 2;
      const newScore = evaluateCards([...heroCards, ...boardCards, nxt]);
      const newCat = scoreCategory(newScore);
      const isHeroRank = heroRanks.has(nxtRank);
      let label = null;
      if (newCat > curCat && (isHeroRank || newCat >= 4)) {
        label = HAND_CATEGORY_NAMES_ZH[newCat];
      } else if (newCat === curCat && curCat === 1 && isHeroRank && newScore > curScore) {
        label = "強化對子";
      }
      if (label) {
        outCards.push({ card: nxt, newCategory: newCat, label });
        if (!byLabel[label]) byLabel[label] = [];
        byLabel[label].push(nxt);
      }
    }

    const totalOuts = outCards.length;
    const turnHitPct = (totalOuts / remCount) * 100;
    let riverHitPct = turnHitPct;
    if (boardCards.length === 3 && remCount >= 2) {
      const missBoth = ((remCount - totalOuts) / remCount) * ((remCount - 1 - totalOuts) / (remCount - 1));
      riverHitPct = (1 - missBoth) * 100;
    }
    return { totalOuts, cards: outCards, byLabel, turnHitPct, riverHitPct };
  }

  function analyzeEquityAndOuts(heroCards, boardCards, oppRanges, samples = 8000, computeOuts = true, preCombos = null) {
    const dead = new Set([...heroCards, ...boardCards]);
    const remDeck = [];
    for (let c = 0; c < 52; c++) if (!dead.has(c)) remDeck.push(c);

    const ranges = oppRanges && oppRanges.length ? oppRanges : [RANGE_PRESETS.TAG.hands];
    const expandedOpps = ranges.map((rng, idx) => {
      if (idx === 0 && preCombos) {
        const filtered = preCombos.filter(cb => !dead.has(cb[0]) && !dead.has(cb[1]));
        if (filtered.length) return filtered;
      }
      const cbs = expandRangeCombos(rng, dead);
      return cbs.length ? cbs : expandRangeCombos(RANGE_PRESETS.ANY.hands, dead);
    });

    const primaryCombos = expandedOpps[0];
    const outs = computeOuts ? analyzeOuts(heroCards, boardCards) : null;
    const need = 5 - boardCards.length;
    const h0 = heroCards[0], h1 = heroCards[1];

    // Exact enumeration for River or small Turn
    if (expandedOpps.length === 1 && (need === 0 || (need === 1 && primaryCombos.length * Math.max(1, remDeck.length - 2) <= 26000))) {
      let wins = 0, ties = 0, losses = 0, total = 0;
      const catCounts = new Array(9).fill(0);
      if (need === 0) {
        const hs = evaluateCards([h0, h1, ...boardCards]);
        const hc = scoreCategory(hs);
        for (const [v0, v1] of primaryCombos) {
          const vs = evaluateCards([v0, v1, ...boardCards]);
          if (hs > vs) wins++;
          else if (hs === vs) ties++;
          else losses++;
          catCounts[hc]++;
          total++;
        }
      } else {
        const [b0, b1, b2, b3] = boardCards;
        for (const [v0, v1] of primaryCombos) {
          for (const r of remDeck) {
            if (r === v0 || r === v1) continue;
            const hs = evaluateCards([h0, h1, b0, b1, b2, b3, r]);
            const vs = evaluateCards([v0, v1, b0, b1, b2, b3, r]);
            if (hs > vs) wins++;
            else if (hs === vs) ties++;
            else losses++;
            catCounts[scoreCategory(hs)]++;
            total++;
          }
        }
      }
      const dist = {};
      for (let i = 0; i < 9; i++) dist[i] = total ? (catCounts[i] / total) * 100 : 0;
      return {
        winPct: total ? (wins / total) * 100 : 0,
        tiePct: total ? (ties / total) * 100 : 0,
        losePct: total ? (losses / total) * 100 : 0,
        equityPct: total ? ((wins + 0.5 * ties) / total) * 100 : 0,
        method: "Exact",
        samples: total,
        handDistribution: dist,
        outs,
        activeOppCombos: primaryCombos.length,
      };
    }

    // Monte Carlo simulation
    let wins = 0, tieEquity = 0, losses = 0, validTrials = 0;
    const catCounts = new Array(9).fill(0);
    const numOpps = expandedOpps.length;
    const remLen = remDeck.length;

    for (let t = 0; t < samples; t++) {
      const used = new Set(dead);
      const oppHands = [];
      let failed = false;

      for (let oi = 0; oi < numOpps; oi++) {
        const combos = expandedOpps[oi];
        let picked = null;
        for (let att = 0; att < 14; att++) {
          const cb = combos[(Math.random() * combos.length) | 0];
          if (!used.has(cb[0]) && !used.has(cb[1])) { picked = cb; break; }
        }
        if (!picked) {
          const avail = combos.filter(cb => !used.has(cb[0]) && !used.has(cb[1]));
          if (!avail.length) { failed = true; break; }
          picked = avail[(Math.random() * avail.length) | 0];
        }
        used.add(picked[0]);
        used.add(picked[1]);
        oppHands.push(picked);
      }
      if (failed) continue;

      const fullBoard = boardCards.slice();
      while (fullBoard.length < 5) {
        const cand = remDeck[(Math.random() * remLen) | 0];
        if (!used.has(cand)) {
          used.add(cand);
          fullBoard.push(cand);
        }
      }

      const hs = evaluateCards([h0, h1, ...fullBoard]);
      let bestOpp = -1;
      let tieOppCount = 0;
      for (let oi = 0; oi < numOpps; oi++) {
        const vs = evaluateCards([oppHands[oi][0], oppHands[oi][1], ...fullBoard]);
        if (vs > bestOpp) {
          bestOpp = vs;
          tieOppCount = vs === hs ? 1 : 0;
        } else if (vs === hs) {
          tieOppCount++;
        }
      }
      if (hs > bestOpp) wins++;
      else if (hs === bestOpp) tieEquity += 1 / (1 + tieOppCount);
      else losses++;

      catCounts[scoreCategory(hs)]++;
      validTrials++;
    }

    const tieEvents = validTrials - wins - losses;
    const dist = {};
    for (let i = 0; i < 9; i++) dist[i] = validTrials ? (catCounts[i] / validTrials) * 100 : 0;

    return {
      winPct: validTrials ? (wins / validTrials) * 100 : 0,
      tiePct: validTrials ? (tieEvents / validTrials) * 100 : 0,
      losePct: validTrials ? (losses / validTrials) * 100 : 0,
      equityPct: validTrials ? ((wins + tieEquity) / validTrials) * 100 : 0,
      method: "Monte Carlo",
      samples: validTrials,
      handDistribution: dist,
      outs,
      activeOppCombos: primaryCombos.length,
    };
  }

  function applyRake(potBb, rakePct, rakeCapBb, isPostflop) {
    if (!isPostflop || rakePct <= 0 || potBb <= 0) return potBb;
    const rake = Math.min(potBb * (rakePct / 100), Math.max(0, rakeCapBb));
    return Math.max(0, potBb - rake);
  }

  function isHeroIP(state) {
    const positions = POSITIONS_BY_COUNT[state.numPlayers] || POSITIONS_BY_COUNT[6];
    const order = positions.length === 2 ? ["BB", "BTN/SB"] : ["SB", "BB", ...positions.slice(0, -2)];
    const heroPos = state.seats[state.heroSeatIndex].position;
    const heroRank = order.indexOf(heroPos);
    const oppRanks = state.seats
      .filter(s => s.isActive && !s.isHero)
      .map(s => order.indexOf(s.position));
    if (!oppRanks.length) return true;
    return heroRank > Math.max(...oppRanks);
  }

  function estimateFoldEquity(state, addedPressureBb, foldOverridePct) {
    if (foldOverridePct !== null && foldOverridePct !== undefined) {
      return Math.max(0, Math.min(0.95, foldOverridePct / 100));
    }
    const opps = state.seats.filter(s => s.isActive && !s.isHero);
    if (!opps.length) return 0;
    const preset = RANGE_PRESETS[opps[0].archetype] || RANGE_PRESETS.TAG;
    const baseFold = preset.defaultFold / 100;
    const pot = Math.max(state.potBb, 1);
    const betRatio = Math.max(0.1, addedPressureBb / pot);
    const sizeFactor =
      betRatio <= 1.2
        ? Math.min(1.30, Math.max(0.62, 0.72 + 0.42 * Math.pow(betRatio, 0.7)))
        : Math.min(1.75, 1.20 + 0.22 * Math.min(betRatio - 1.2, 2.5));
    const maxFold = state.street !== "Preflop" && state.toCallBb > 0 ? 0.74 : 0.85;
    let singleFold = Math.max(0.08, Math.min(maxFold, baseFold * sizeFactor));
    if (state.street === "Preflop") singleFold = Math.min(0.85, singleFold * 1.08);
    return Math.max(0.03, Math.min(0.90, Math.pow(singleFold, opps.length)));
  }

  function recommendActions(state, equity, oppRanges, primaryCombos) {
    const pot = Math.max(0.01, state.potBb);
    const toCall = Math.max(0, state.toCallBb);
    const effStack = Math.max(0, state.effectiveStackBb);
    const eq = equity.equityPct / 100;
    const isPostflop = state.street !== "Preflop";
    const ip = isHeroIP(state);

    const actualCall = Math.min(toCall, effStack);
    const potOddsPct = actualCall > 0 ? (actualCall / (pot + actualCall)) * 100 : 0;
    const spr = pot > 0 ? effStack / pot : 0;
    const mdfPct = actualCall > 0 ? (pot / (pot + actualCall)) * 100 : 100;

    const actions = [];

    if (actualCall > 0) {
      actions.push({
        actionKey: "FOLD",
        label: "棄牌 (Fold)",
        betSizeBb: 0,
        evBb: 0,
        evRawBb: 0,
        winVsContinuePct: 0,
        foldEquityPct: 0,
        breakEvenFoldPct: null,
        isBest: false,
        note: "放棄目前底池，止損 EV = 0.00 BB。",
      });

      const netPotCall = applyRake(pot + actualCall, state.rakePct, state.rakeCapBb, isPostflop);
      const evRaw = eq * netPotCall - actualCall;
      let impAdj = 0;
      if (state.includeImpliedOdds && state.street !== "River") {
        const remStack = Math.max(0, effStack - actualCall);
        if (equity.outs && equity.outs.totalOuts >= 4 && eq < 0.58 && spr >= 1.5) {
          const hitProb = equity.outs.turnHitPct / 100;
          const potExtra = Math.min(remStack * 0.22, pot * 0.40);
          impAdj += hitProb * potExtra * (ip ? 1.05 : 0.85);
        }
        impAdj += ip ? pot * 0.025 * eq : -pot * 0.04 * (1 - Math.abs(2 * eq - 1));
      }
      const evCall = evRaw + impAdj;
      const callLabel = actualCall >= effStack - 1e-4 ? "跟注 All-In (Call)" : `跟注 (Call ${actualCall.toFixed(1)} BB)`;
      actions.push({
        actionKey: "CALL",
        label: callLabel,
        betSizeBb: actualCall,
        evBb: evCall,
        evRawBb: evRaw,
        winVsContinuePct: equity.equityPct,
        foldEquityPct: 0,
        breakEvenFoldPct: null,
        isBest: false,
        note: `需勝率 ${potOddsPct.toFixed(1)}%，真實勝率 ${equity.equityPct.toFixed(1)}%` +
          (Math.abs(impAdj) >= 0.05 ? `（隱含/位置調整 ${impAdj >= 0 ? "+" : ""}${impAdj.toFixed(2)} BB）` : ""),
      });
    } else {
      const netPotCheck = applyRake(pot, state.rakePct, state.rakeCapBb, isPostflop);
      const eqr = !state.includeImpliedOdds || state.street === "River" ? 1.0 : (ip ? 1.03 : 0.92);
      const evRaw = eq * netPotCheck;
      const evCheck = Math.min(netPotCheck, evRaw * eqr);
      actions.push({
        actionKey: "CHECK",
        label: "過牌 (Check)",
        betSizeBb: 0,
        evBb: evCheck,
        evRawBb: evRaw,
        winVsContinuePct: equity.equityPct,
        foldEquityPct: 0,
        breakEvenFoldPct: null,
        isBest: false,
        note: `免費看下一張牌／攤牌（位置實現率 ${(eqr * 100).toFixed(0)}%）。`,
      });
    }

    if (effStack > actualCall + 0.01) {
      const candidates = [];
      if (actualCall === 0) {
        for (const [key, lbl, mult] of [
          ["BET_33", "下注 33% 池", 0.33],
          ["BET_50", "下注 50% 池", 0.50],
          ["BET_75", "下注 75% 池", 0.75],
          ["BET_100", "下注 100% 池", 1.00],
        ]) {
          const sz = Math.round(pot * mult * 100) / 100;
          if (sz >= 0.5 && sz < effStack - 0.1) candidates.push([key, `${lbl} (${sz.toFixed(1)} BB)`, sz]);
        }
        candidates.push(["ALL_IN", `全下 All-In (${effStack.toFixed(1)} BB)`, effStack]);
      } else {
        const minR = Math.min(effStack, Math.round(actualCall * 2.5 * 100) / 100);
        const potR = Math.min(effStack, Math.round((pot + 2 * actualCall) * 100) / 100);
        if (minR < effStack - 0.1) candidates.push(["RAISE_25X", `加注 2.5x (${minR.toFixed(1)} BB)`, minR]);
        if (potR > minR + 0.5 && potR < effStack - 0.1) candidates.push(["RAISE_POT", `滿池加注 (${potR.toFixed(1)} BB)`, potR]);
        candidates.push(["ALL_IN", `加注全下 All-In (${effStack.toFixed(1)} BB)`, effStack]);
      }

      const seenSizes = [];
      for (const [key, lbl, betSz] of candidates) {
        if (seenSizes.some(s => Math.abs(betSz - s) < 0.25)) continue;
        seenSizes.push(betSz);

        const addedPressure = Math.max(0.1, betSz - actualCall);
        const foldProb = estimateFoldEquity(state, addedPressure, state.foldOverridePct);
        let eqVsContPct = equity.equityPct;
        if (primaryCombos.length && foldProb > 0.05) {
          const contCombos = filterContinuingRange(primaryCombos, state.boardCards, Math.max(0.06, 1 - foldProb));
          if (contCombos.length) {
            eqVsContPct = analyzeEquityAndOuts(state.heroCards, state.boardCards, oppRanges, 2500, false, contCombos).equityPct;
          }
        }
        const eqVsCont = eqVsContPct / 100;
        const potIfFold = applyRake(pot, state.rakePct, state.rakeCapBb, isPostflop);
        const oppAdd = Math.max(0, betSz - actualCall);
        const netPotCalled = applyRake(pot + betSz + oppAdd, state.rakePct, state.rakeCapBb, true);
        const evCalled = eqVsCont * netPotCalled - betSz;
        const evRaw = foldProb * potIfFold + (1 - foldProb) * evCalled;
        let aggAdj = 0;
        if (state.includeImpliedOdds && state.street !== "River" && betSz < effStack) {
          aggAdj = pot * (ip ? 0.015 : -0.01);
        }
        const evBet = evRaw + aggAdj;
        const beFold = potIfFold + betSz > 0 ? (betSz / (potIfFold + betSz)) * 100 : 0;

        actions.push({
          actionKey: key,
          label: lbl,
          betSizeBb: betSz,
          evBb: evBet,
          evRawBb: evRaw,
          winVsContinuePct: eqVsContPct,
          foldEquityPct: foldProb * 100,
          breakEvenFoldPct: beFold,
          isBest: false,
          note: `棄牌率 ${(foldProb * 100).toFixed(0)}%｜被跟注勝率 ${eqVsContPct.toFixed(1)}%｜損益兩平棄牌率 ${beFold.toFixed(0)}%`,
        });
      }
    }

    actions.sort((a, b) => {
      const diff = Math.round(b.evBb * 1000) - Math.round(a.evBb * 1000);
      return diff !== 0 ? diff : a.betSizeBb - b.betSizeBb;
    });
    if (actions.length) actions[0].isBest = true;

    const best = actions[0];
    const posText = ip ? "有利位置 (IP)" : "不利位置 (OOP)";
    const parts = [
      `位於 ${state.street}（${posText}），SPR = ${spr.toFixed(2)}，Hero 勝率 ${equity.equityPct.toFixed(1)}%。`,
    ];
    if (toCall > 0) {
      const edge = equity.equityPct - potOddsPct;
      parts.push(`底池賠率門檻 ${potOddsPct.toFixed(1)}%（勝率${edge >= 0 ? "高於" : "低於"}門檻 ${Math.abs(edge).toFixed(1)}%）。`);
    }
    if (equity.outs && equity.outs.totalOuts > 0) {
      parts.push(`共有 ${equity.outs.totalOuts} 張補牌（下張命中率 ${equity.outs.turnHitPct.toFixed(1)}%）。`);
    }
    parts.push(`推薦最佳打法：【${best.label}】，預期 EV = ${best.evBb >= 0 ? "+" : ""}${best.evBb.toFixed(2)} BB。`);

    return { actions, bestAction: best, potOddsPct, spr, mdfPct, summaryZh: parts.join(" ") };
  }

  function stratifyCombos(combos, maxN) {
    if (combos.length <= maxN) return combos;
    const out = [];
    const step = combos.length / maxN;
    for (let i = 0; i < maxN; i++) out.push(combos[Math.floor(i * step)]);
    return out;
  }

  function buildOutcomeTree(state, equity, primaryCombos) {
    const hero = state.heroCards;
    const board = state.boardCards;
    const dead = new Set([...hero, ...board]);
    const remDeck = [];
    for (let c = 0; c < 52; c++) if (!dead.has(c)) remDeck.push(c);

    if (state.street === "River" || board.length === 5) {
      const hs = evaluateCards([...hero, ...board]);
      let w = 0, t = 0, l = 0;
      for (const [v0, v1] of primaryCombos) {
        const vs = evaluateCards([v0, v1, ...board]);
        if (hs > vs) w++; else if (hs === vs) t++; else l++;
      }
      const tot = Math.max(1, w + t + l);
      const children = [];
      if (w) children.push({ id: "r_w", title: "領先組合 (Hero 勝)", subtitle: `${w}/${tot} 組`, branchProbPct: (w / tot) * 100, winPct: 100, children: [] });
      if (t) children.push({ id: "r_t", title: "平手組合 (Chop)", subtitle: `${t}/${tot} 組`, branchProbPct: (t / tot) * 100, winPct: 50, children: [] });
      if (l) children.push({ id: "r_l", title: "落後組合 (Hero 敗)", subtitle: `${l}/${tot} 組`, branchProbPct: (l / tot) * 100, winPct: 0, children: [] });
      return { id: "out_root", title: "河牌攤牌勝率分支 (River)", subtitle: `總勝率 ${equity.equityPct.toFixed(1)}%`, branchProbPct: 100, winPct: equity.equityPct, children };
    }

    if (state.street === "Turn" || board.length === 4) {
      const combos = stratifyCombos(primaryCombos, 140);
      const [h0, h1] = hero;
      const [b0, b1, b2, b3] = board;
      const buckets = { crush: [], ahead: [], close: [], behind: [] };
      for (const rCard of remDeck) {
        const hs = evaluateCards([h0, h1, b0, b1, b2, b3, rCard]);
        const hCat = scoreCategory(hs);
        let w = 0, ti = 0, tot = 0;
        for (const [v0, v1] of combos) {
          if (v0 === rCard || v1 === rCard) continue;
          const vs = evaluateCards([v0, v1, b0, b1, b2, b3, rCard]);
          if (hs > vs) w++; else if (hs === vs) ti++;
          tot++;
        }
        const wp = tot ? ((w + 0.5 * ti) / tot) * 100 : 50;
        if (wp >= 80) buckets.crush.push([rCard, wp, hCat]);
        else if (wp >= 50) buckets.ahead.push([rCard, wp, hCat]);
        else if (wp >= 20) buckets.close.push([rCard, wp, hCat]);
        else buckets.behind.push([rCard, wp, hCat]);
      }
      const totCards = Math.max(1, remDeck.length);
      const children = [];
      for (const [k, title] of [
        ["crush", "強勢必勝河牌 (≥80%)"],
        ["ahead", "優勢領先河牌 (50~80%)"],
        ["close", "邊緣抓詐河牌 (20~50%)"],
        ["behind", "危險落後河牌 (<20%)"],
      ]) {
        const items = buckets[k].sort((a, b) => b[1] - a[1]);
        if (!items.length) continue;
        const avgW = items.reduce((s, x) => s + x[1], 0) / items.length;
        const sampleTxt = items.slice(0, 6).map(x => cardToPretty(x[0])).join(" ");
        children.push({
          id: "t_" + k,
          title,
          subtitle: `${items.length} 張 (${sampleTxt}${items.length > 6 ? "..." : ""})`,
          branchProbPct: (items.length / totCards) * 100,
          winPct: avgW,
          children: items.slice(0, 4).map(([rc, rw, rcat]) => ({
            id: `t_${k}_${rc}`,
            title: `河牌 ${cardToPretty(rc)} (${HAND_CATEGORY_NAMES_ZH[rcat]})`,
            subtitle: `單張機率 ${((1 / totCards) * 100).toFixed(1)}%`,
            branchProbPct: (1 / items.length) * 100,
            winPct: rw,
            children: [],
          })),
        });
      }
      return { id: "out_root", title: "Turn → River 後續勝率樹", subtitle: `窮舉 ${remDeck.length} 張河牌｜當前勝率 ${equity.equityPct.toFixed(1)}%`, branchProbPct: 100, winPct: equity.equityPct, children };
    }

    if (state.street === "Flop" || board.length === 3) {
      const combos = stratifyCombos(primaryCombos, 75);
      const [h0, h1] = hero;
      const [b0, b1, b2] = board;
      const curCat = scoreCategory(evaluateCards([h0, h1, b0, b1, b2]));
      const hRanks = new Set([h0 >> 2, h1 >> 2]);
      const buckets = { upgrade: [], good: [], neutral: [], scare: [] };

      for (const tCard of remDeck) {
        const newCat = scoreCategory(evaluateCards([h0, h1, b0, b1, b2, tCard]));
        const rivers = remDeck.filter(c => c !== tCard);
        const step = Math.max(1, Math.floor(rivers.length / 12));
        let w = 0, ti = 0, tot = 0;
        for (let ri = 0; ri < rivers.length; ri += step) {
          const rCard = rivers[ri];
          const hs = evaluateCards([h0, h1, b0, b1, b2, tCard, rCard]);
          for (const [v0, v1] of combos) {
            if (v0 === tCard || v1 === tCard || v0 === rCard || v1 === rCard) continue;
            const vs = evaluateCards([v0, v1, b0, b1, b2, tCard, rCard]);
            if (hs > vs) w++; else if (hs === vs) ti++;
            tot++;
          }
        }
        const tw = tot ? ((w + 0.5 * ti) / tot) * 100 : equity.equityPct;
        const isHeroUp = newCat > curCat && (hRanks.has(tCard >> 2) || newCat >= 4);
        if (isHeroUp && tw >= 55) buckets.upgrade.push([tCard, tw, newCat]);
        else if (tw >= Math.max(55, equity.equityPct + 5)) buckets.good.push([tCard, tw, newCat]);
        else if (tw >= Math.max(28, equity.equityPct - 10)) buckets.neutral.push([tCard, tw, newCat]);
        else buckets.scare.push([tCard, tw, newCat]);
      }

      const totCards = Math.max(1, remDeck.length);
      const children = [];
      for (const [k, title] of [
        ["upgrade", "強力命中補牌 (成強牌/聽牌實現)"],
        ["good", "有利轉牌 (維持或擴大領先)"],
        ["neutral", "安全過渡張 / 聽牌延續"],
        ["scare", "威脅張 / 空白張 (勝率下滑)"],
      ]) {
        const items = buckets[k].sort((a, b) => b[1] - a[1]);
        if (!items.length) continue;
        const avgW = items.reduce((s, x) => s + x[1], 0) / items.length;
        const sampleTxt = items.slice(0, 6).map(x => cardToPretty(x[0])).join(" ");
        children.push({
          id: "f_" + k,
          title,
          subtitle: `${items.length} 張 (${sampleTxt}${items.length > 6 ? "..." : ""})`,
          branchProbPct: (items.length / totCards) * 100,
          winPct: avgW,
          children: items.slice(0, 4).map(([tc, tw, tcat]) => ({
            id: `f_${k}_${tc}`,
            title: `轉牌 ${cardToPretty(tc)} (${HAND_CATEGORY_NAMES_ZH[tcat]})`,
            subtitle: `機率 ${((1 / totCards) * 100).toFixed(1)}% → River 勝率 ${tw.toFixed(1)}%`,
            branchProbPct: (1 / items.length) * 100,
            winPct: tw,
            children: [],
          })),
        });
      }
      return { id: "out_root", title: "Flop → Turn → River 勝率分支樹", subtitle: `掃描 ${remDeck.length} 張轉牌｜當前勝率 ${equity.equityPct.toFixed(1)}%`, branchProbPct: 100, winPct: equity.equityPct, children };
    }

    // Preflop -> Flop texture branches
    const combos = stratifyCombos(primaryCombos, 80);
    const [h0, h1] = hero;
    const hr0 = h0 >> 2, hr1 = h1 >> 2, hs0 = h0 & 3, hs1 = h1 & 3;
    const bucketWins = { monster: [], top_pair: [], draw: [], mid_pair: [], miss: [] };
    const bucketSample = {};
    const trials = 300;
    for (let t = 0; t < trials; t++) {
      // Sample 3 distinct board cards
      const b = [];
      const bSet = new Set();
      while (b.length < 3) {
        const c = remDeck[(Math.random() * remDeck.length) | 0];
        if (!bSet.has(c)) { bSet.add(c); b.push(c); }
      }
      const bRanks = b.map(c => c >> 2);
      const bSuits = b.map(c => c & 3);
      const cat = scoreCategory(evaluateCards([h0, h1, ...b]));
      const maxBR = Math.max(...bRanks);
      const hasFD = (hs0 === hs1 && bSuits.filter(s => s === hs0).length >= 2) ||
        bSuits.filter(s => s === hs0).length >= 3 || bSuits.filter(s => s === hs1).length >= 3;

      let key = "miss";
      if (cat >= 2 && (bRanks.includes(hr0) || bRanks.includes(hr1) || cat >= 4)) key = "monster";
      else if (cat === 1 && ((hr0 === hr1 && hr0 > maxBR) || hr0 === maxBR || hr1 === maxBR)) key = "top_pair";
      else if (hasFD) key = "draw";
      else if (cat === 1) key = "mid_pair";

      let w = 0, ti = 0, tot = 0;
      for (let r = 0; r < 10; r++) {
        const [v0, v1] = combos[(Math.random() * combos.length) | 0];
        if (bSet.has(v0) || bSet.has(v1)) continue;
        let tc = -1, rc = -1;
        while (tc < 0) {
          const cand = remDeck[(Math.random() * remDeck.length) | 0];
          if (!bSet.has(cand) && cand !== v0 && cand !== v1) tc = cand;
        }
        while (rc < 0) {
          const cand = remDeck[(Math.random() * remDeck.length) | 0];
          if (!bSet.has(cand) && cand !== v0 && cand !== v1 && cand !== tc) rc = cand;
        }
        const hs = evaluateCards([h0, h1, ...b, tc, rc]);
        const vs = evaluateCards([v0, v1, ...b, tc, rc]);
        if (hs > vs) w++; else if (hs === vs) ti++;
        tot++;
      }
      const eq = tot ? ((w + 0.5 * ti) / tot) * 100 : equity.equityPct;
      bucketWins[key].push(eq);
      if (!bucketSample[key]) bucketSample[key] = b;
    }

    const totalN = Math.max(1, Object.values(bucketWins).reduce((s, arr) => s + arr.length, 0));
    const children = [];
    for (const [k, title] of [
      ["monster", "強成牌 (兩對/三條/順/同花)"],
      ["top_pair", "超對 / 擊中頂對"],
      ["draw", "同花聽牌 (Flush Draw)"],
      ["mid_pair", "中低對子"],
      ["miss", "高張未中 (Air / Overcards)"],
    ]) {
      const vals = bucketWins[k];
      if (!vals.length) continue;
      const avgW = vals.reduce((s, x) => s + x, 0) / vals.length;
      const samp = (bucketSample[k] || []).map(cardToPretty).join(" ");
      children.push({
        id: "pre_" + k,
        title,
        subtitle: `範例 [${samp}]｜出現 ${vals.length}/${totalN}`,
        branchProbPct: (vals.length / totalN) * 100,
        winPct: avgW,
        children: [],
      });
    }
    return { id: "out_root", title: "Preflop → Flop 落地勝率樹", subtitle: `總翻前勝率 ${equity.equityPct.toFixed(1)}%`, branchProbPct: 100, winPct: equity.equityPct, children };
  }

  function buildDecisionTree(state, equity, actions, outcomeTree) {
    const picked = [];
    const seen = new Set();
    for (const key of ["FOLD", "CHECK", "CALL"]) {
      for (const a of actions) {
        if (a.actionKey === key && !seen.has(key)) { picked.push(a); seen.add(key); }
      }
    }
    for (const a of actions.filter(x => !["FOLD", "CHECK", "CALL"].includes(x.actionKey)).slice(0, 2)) {
      picked.push(a);
    }
    picked.sort((a, b) => b.evBb - a.evBb);

    const children = picked.map((act, idx) => {
      const node = {
        id: `dec_${idx}_${act.actionKey}`,
        title: act.label + (act.isBest ? " ★最佳" : ""),
        subtitle: `EV: ${act.evBb >= 0 ? "+" : ""}${act.evBb.toFixed(2)} BB`,
        branchProbPct: 100 / Math.max(1, picked.length),
        winPct: act.winVsContinuePct,
        evBb: act.evBb,
        children: [],
      };
      if (act.actionKey === "FOLD") {
        node.children.push({ id: `dec_${idx}_f`, title: "棄牌結束", subtitle: "EV = 0.00 BB", branchProbPct: 100, winPct: 0, children: [] });
      } else if (act.actionKey === "CHECK" || act.actionKey === "CALL") {
        node.children = outcomeTree.children.map((ch, ci) => ({ ...ch, id: `dec_${idx}_c_${ci}` }));
      } else {
        const fp = act.foldEquityPct;
        node.children.push({ id: `dec_${idx}_vf`, title: "對手棄牌 (Fold)", subtitle: `直接贏得底池 ${state.potBb.toFixed(1)} BB`, branchProbPct: fp, winPct: 100, children: [] });
        node.children.push({
          id: `dec_${idx}_vc`,
          title: "對手跟注 (Call)",
          subtitle: `對抗續戰範圍勝率 ${act.winVsContinuePct.toFixed(1)}%`,
          branchProbPct: Math.max(0, 100 - fp),
          winPct: act.winVsContinuePct,
          children: outcomeTree.children.map((ch, ci) => ({ ...ch, id: `dec_${idx}_vc_${ci}` })),
        });
      }
      return node;
    });

    return {
      id: "dec_root",
      title: `${state.street} 決策節點`,
      subtitle: `底池 ${state.potBb.toFixed(1)} BB｜Hero 勝率 ${equity.equityPct.toFixed(1)}%`,
      branchProbPct: 100,
      winPct: equity.equityPct,
      children,
    };
  }

  function analyzeTable(state, samples = 7500) {
    const dead = new Set([...state.heroCards, ...state.boardCards]);
    const opps = state.seats.filter(s => s.isActive && !s.isHero);
    const oppRanges = opps.length
      ? opps.map(s => (s.customRange && s.customRange.length ? s.customRange : (RANGE_PRESETS[s.archetype] || RANGE_PRESETS.TAG).hands))
      : [RANGE_PRESETS.TAG.hands];
    let primaryCombos = expandRangeCombos(oppRanges[0], dead);
    if (!primaryCombos.length) primaryCombos = expandRangeCombos(RANGE_PRESETS.ANY.hands, dead);

    const equity = analyzeEquityAndOuts(state.heroCards, state.boardCards, oppRanges, samples, true, primaryCombos);
    const evRes = recommendActions(state, equity, oppRanges, primaryCombos);
    const outcomeTree = buildOutcomeTree(state, equity, primaryCombos);
    const decisionTree = buildDecisionTree(state, equity, evRes.actions, outcomeTree);

    return {
      equity,
      actions: evRes.actions,
      bestAction: evRes.bestAction,
      potOddsPct: evRes.potOddsPct,
      spr: evRes.spr,
      mdfPct: evRes.mdfPct,
      summaryZh: evRes.summaryZh,
      outcomeTree,
      decisionTree,
    };
  }

  global.PokerEngine = {
    RANK_CHARS,
    SUIT_CHARS,
    RANK_DISPLAY,
    SUIT_SYMBOLS,
    MATRIX_RANKS,
    HAND_CATEGORY_NAMES_ZH,
    POSITIONS_BY_COUNT,
    CANONICAL_HANDS,
    RANGE_PRESETS,
    comboCountForHand,
    topPercentMatrix,
    canonicalHandName,
    cardFromStr,
    cardToStr,
    cardToPretty,
    parseCards,
    evaluateCards,
    scoreCategory,
    analyzeTable,
  };
})(typeof self !== "undefined" ? self : window);
