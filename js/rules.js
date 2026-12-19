(function (global) {
  'use strict';

  const SUITS = ['S', 'H', 'C', 'D']; // Spades, Hearts, Clubs, Diamonds
  const SUIT_SYMBOLS = { S: '♠', H: '♥', C: '♣', D: '♦' };
  const SUIT_COLORS = { S: 'black', H: 'red', C: 'black', D: 'red' };
  const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  const RANK_LABELS = {
    2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8',
    9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A'
  };

  const HAND_CATEGORIES = {
    HIGH_CARD: 1,
    PAIR: 2,
    STRAIGHT: 3,
    FLUSH: 4,
    STRAIGHT_FLUSH: 5,
    LEOPARD: 6
  };

  const CATEGORY_NAMES = {
    1: '散牌',
    2: '对子',
    3: '顺子',
    4: '金花',
    5: '顺金',
    6: '豹子'
  };

  // Classic rules exact combinatorial counts out of C(52, 3) = 22100
  const EXACT_STATS = [
    { key: 'LEOPARD', category: 6, name: '豹子（三条）', count: 52, total: 22100 },
    { key: 'STRAIGHT_FLUSH', category: 5, name: '顺金（同花顺）', count: 48, total: 22100 },
    { key: 'FLUSH', category: 4, name: '金花（同花）', count: 1096, total: 22100 },
    { key: 'STRAIGHT', category: 3, name: '顺子', count: 720, total: 22100 },
    { key: 'PAIR', category: 2, name: '对子', count: 3744, total: 22100 },
    { key: 'HIGH_CARD', category: 1, name: '散牌（单张）', count: 16440, total: 22100 }
  ];

  // Build standard 52-card deck: id 0..51
  // suitIndex = Math.floor(id / 13), rankIndex = id % 13 -> rank = rankIndex + 2
  function createDeck() {
    const deck = [];
    for (let s = 0; s < 4; s++) {
      for (let r = 0; r < 13; r++) {
        const suit = SUITS[s];
        const rank = r + 2;
        deck.push({
          id: s * 13 + r,
          suit,
          suitIndex: s,
          rank,
          label: RANK_LABELS[rank],
          symbol: SUIT_SYMBOLS[suit],
          color: SUIT_COLORS[suit]
        });
      }
    }
    return deck;
  }

  const FULL_DECK = createDeck();

  function getCardById(id) {
    return FULL_DECK[id];
  }

  function shuffleDeck(cards) {
    const arr = cards.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  /**
   * Fast evaluation from 3 card IDs (0..51) under Classic Rules:
   * - Straight order: AKQ (14) > A23 (13) > KQJ (12) > ... > 432 (3)
   * - Special 235: unsuited 2, 3, 5 beats any Leopard (豹子)
   * Returns a numeric baseScore (comparable for normal hands) and metadata.
   */
  function evaluateCardIds(id0, id1, id2) {
    const s0 = (id0 / 13) | 0;
    const s1 = (id1 / 13) | 0;
    const s2 = (id2 / 13) | 0;

    let r0 = (id0 % 13) + 2;
    let r1 = (id1 % 13) + 2;
    let r2 = (id2 % 13) + 2;

    // Sort descending: r0 >= r1 >= r2
    if (r0 < r1) { const t = r0; r0 = r1; r1 = t; }
    if (r1 < r2) { const t = r1; r1 = r2; r2 = t; }
    if (r0 < r1) { const t = r0; r0 = r1; r1 = t; }

    const isFlush = (s0 === s1 && s1 === s2);

    // 1. Leopard (Three of a kind)
    if (r0 === r1 && r1 === r2) {
      return {
        category: HAND_CATEGORIES.LEOPARD,
        score: 6 * 1000000 + r0 * 10000,
        ranks: [r0, r1, r2],
        isSpecial235: false,
        name: '豹子',
        detail: `${RANK_LABELS[r0]}${RANK_LABELS[r0]}${RANK_LABELS[r0]} 豹子`
      };
    }

    // Check straight
    let straightPower = 0;
    let straightLabel = '';
    if (r0 === 14 && r1 === 13 && r2 === 12) {
      straightPower = 14; // AKQ largest
      straightLabel = 'AKQ';
    } else if (r0 === 14 && r1 === 3 && r2 === 2) {
      straightPower = 13; // A23 second largest (classic rule)
      straightLabel = 'A23';
    } else if (r0 - r1 === 1 && r1 - r2 === 1) {
      straightPower = r0 - 1; // KQJ=12, QJT=11, ..., 432=3
      straightLabel = `${RANK_LABELS[r0]}${RANK_LABELS[r1]}${RANK_LABELS[r2]}`;
    }

    // 2. Straight Flush (顺金)
    if (straightPower > 0 && isFlush) {
      return {
        category: HAND_CATEGORIES.STRAIGHT_FLUSH,
        score: 5 * 1000000 + straightPower * 10000,
        ranks: [r0, r1, r2],
        isSpecial235: false,
        name: '顺金',
        detail: `${straightLabel} 顺金`
      };
    }

    // 3. Flush (金花)
    if (isFlush) {
      return {
        category: HAND_CATEGORIES.FLUSH,
        score: 4 * 1000000 + r0 * 256 + r1 * 16 + r2,
        ranks: [r0, r1, r2],
        isSpecial235: false,
        name: '金花',
        detail: `${RANK_LABELS[r0]}高 金花`
      };
    }

    // 4. Straight (顺子)
    if (straightPower > 0) {
      return {
        category: HAND_CATEGORIES.STRAIGHT,
        score: 3 * 1000000 + straightPower * 10000,
        ranks: [r0, r1, r2],
        isSpecial235: false,
        name: '顺子',
        detail: `${straightLabel} 顺子`
      };
    }

    // 5. Pair (对子)
    if (r0 === r1 || r1 === r2) {
      const pairRank = r1;
      const kicker = (r0 === r1) ? r2 : r0;
      return {
        category: HAND_CATEGORIES.PAIR,
        score: 2 * 1000000 + pairRank * 256 + kicker,
        ranks: [pairRank, kicker],
        isSpecial235: false,
        name: '对子',
        detail: `对${RANK_LABELS[pairRank]}带${RANK_LABELS[kicker]}`
      };
    }

    // 6. High Card (散牌)
    const isSpecial235 = (r0 === 5 && r1 === 3 && r2 === 2); // already non-flush
    return {
      category: HAND_CATEGORIES.HIGH_CARD,
      score: 1 * 1000000 + r0 * 256 + r1 * 16 + r2,
      ranks: [r0, r1, r2],
      isSpecial235,
      name: isSpecial235 ? '特殊235' : '散牌',
      detail: isSpecial235 ? '235 散牌（吃豹子）' : `${RANK_LABELS[r0]}高 散牌`
    };
  }

  function evaluateHand(cards) {
    return evaluateCardIds(cards[0].id, cards[1].id, cards[2].id);
  }

  /**
   * Fast integer score packing for hot-loop Monte Carlo simulations.
   * Returns an integer:
   * - bit 24: isSpecial235 flag
   * - bits 20..23: category (1..6)
   * - bits 0..19: subscore
   */
  function evaluateCardIdsFast(id0, id1, id2) {
    const s0 = (id0 / 13) | 0;
    const s1 = (id1 / 13) | 0;
    const s2 = (id2 / 13) | 0;

    let r0 = (id0 % 13) + 2;
    let r1 = (id1 % 13) + 2;
    let r2 = (id2 % 13) + 2;

    if (r0 < r1) { const t = r0; r0 = r1; r1 = t; }
    if (r1 < r2) { const t = r1; r1 = r2; r2 = t; }
    if (r0 < r1) { const t = r0; r0 = r1; r1 = t; }

    const isFlush = (s0 === s1 && s1 === s2);

    if (r0 === r1 && r1 === r2) {
      return (6 << 20) | r0;
    }

    let sp = 0;
    if (r0 === 14 && r1 === 13 && r2 === 12) {
      sp = 14;
    } else if (r0 === 14 && r1 === 3 && r2 === 2) {
      sp = 13;
    } else if (r0 - r1 === 1 && r1 - r2 === 1) {
      sp = r0 - 1;
    }

    if (sp > 0) {
      return ((isFlush ? 5 : 3) << 20) | sp;
    }

    if (isFlush) {
      return (4 << 20) | (r0 << 8) | (r1 << 4) | r2;
    }

    if (r0 === r1) {
      return (2 << 20) | (r0 << 4) | r2;
    }
    if (r1 === r2) {
      return (2 << 20) | (r1 << 4) | r0;
    }

    const specialBit = (r0 === 5 && r1 === 3 && r2 === 2) ? (1 << 24) : 0;
    return specialBit | (1 << 20) | (r0 << 8) | (r1 << 4) | r2;
  }

  /**
   * Compare two evaluated hands (from evaluateHand / evaluateCardIds).
   * Returns:
   *  1 if evalA beats evalB
   * -1 if evalB beats evalA
   *  0 if exact tie
   */
  function compareEvaluated(evalA, evalB) {
    // Classic 235 eats Leopard
    if (evalA.isSpecial235 && evalB.category === HAND_CATEGORIES.LEOPARD) {
      return 1;
    }
    if (evalB.isSpecial235 && evalA.category === HAND_CATEGORIES.LEOPARD) {
      return -1;
    }
    if (evalA.score > evalB.score) return 1;
    if (evalA.score < evalB.score) return -1;
    return 0;
  }

  /**
   * Compare two hands for active "比牌" (initiator vs target).
   * In classic Zhajinhua, exact tie means initiator loses!
   * Returns { winner: 'initiator' | 'target', isTie: boolean, specialTriggered: boolean }
   */
  function compareForChallenge(initiatorCards, targetCards) {
    const evalInit = evaluateHand(initiatorCards);
    const evalTgt = evaluateHand(targetCards);
    const cmp = compareEvaluated(evalInit, evalTgt);
    const specialTriggered =
      (evalInit.isSpecial235 && evalTgt.category === HAND_CATEGORIES.LEOPARD) ||
      (evalTgt.isSpecial235 && evalInit.category === HAND_CATEGORIES.LEOPARD);

    if (cmp > 0) {
      return { winner: 'initiator', isTie: false, specialTriggered, evalInit, evalTgt };
    }
    // cmp <= 0 -> target wins (including tie!)
    return { winner: 'target', isTie: cmp === 0, specialTriggered, evalInit, evalTgt };
  }

  /**
   * Determine winner(s) among 2+ evaluated hands at a multi-way showdown.
   * Classic convention: if any hand is Leopard AND any hand is 235, 235 hand(s) win.
   * Otherwise highest score wins (ties share).
   * @param {Array<{id: any, evalResult: object}>} entries
   * @returns {{ winners: Array, specialTriggered: boolean }}
   */
  function resolveShowdown(entries) {
    if (!entries || entries.length === 0) return { winners: [], specialTriggered: false };
    if (entries.length === 1) return { winners: [entries[0]], specialTriggered: false };

    const hasLeopard = entries.some(e => e.evalResult.category === HAND_CATEGORIES.LEOPARD);
    const specials = entries.filter(e => e.evalResult.isSpecial235);

    if (hasLeopard && specials.length > 0) {
      return { winners: specials, specialTriggered: true };
    }

    let bestScore = -1;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].evalResult.score > bestScore) {
        bestScore = entries[i].evalResult.score;
      }
    }
    const winners = entries.filter(e => e.evalResult.score === bestScore);
    return { winners, specialTriggered: false };
  }

  function formatCard(card) {
    return `${card.symbol}${card.label}`;
  }

  function sortCardsForDisplay(cards) {
    return cards.slice().sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      return a.suitIndex - b.suitIndex;
    });
  }

  const ZhajinhuaRules = {
    SUITS,
    SUIT_SYMBOLS,
    SUIT_COLORS,
    RANKS,
    RANK_LABELS,
    HAND_CATEGORIES,
    CATEGORY_NAMES,
    EXACT_STATS,
    FULL_DECK,
    createDeck,
    getCardById,
    shuffleDeck,
    evaluateCardIds,
    evaluateCardIdsFast,
    evaluateHand,
    compareEvaluated,
    compareForChallenge,
    resolveShowdown,
    formatCard,
    sortCardsForDisplay
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ZhajinhuaRules;
  } else {
    global.ZhajinhuaRules = ZhajinhuaRules;
  }
})(typeof window !== 'undefined' ? window : globalThis);
