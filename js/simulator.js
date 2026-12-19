(function (global) {
  'use strict';

  const Rules = (typeof module !== 'undefined' && module.exports)
    ? require('./rules.js')
    : global.ZhajinhuaRules;

  const SPECIAL_BIT = 1 << 24;
  const CAT_SHIFT = 20;
  const CAT_MASK = 0xF;
  const SCORE_MASK = 0xFFFFFF; // bits 0..23

  /**
   * Monte Carlo simulation of a specific 3-card hand against N random opponents.
   * Classic rules: A23 is 2nd biggest straight, unsuited 235 beats Leopard.
   *
   * @param {number[]} heroCardIds - array of 3 distinct card IDs (0..51)
   * @param {number} numOpponents - 1..15 (typically 1..8)
   * @param {number} iterations - number of Monte Carlo trials
   */
  function simulateHandWinRate(heroCardIds, numOpponents, iterations) {
    const trials = Math.max(100, Math.min(200000, iterations || 10000));
    const oppCount = Math.max(1, Math.min(15, numOpponents || 1));

    const heroEval = Rules.evaluateCardIds(heroCardIds[0], heroCardIds[1], heroCardIds[2]);
    const heroPacked = Rules.evaluateCardIdsFast(heroCardIds[0], heroCardIds[1], heroCardIds[2]);
    const heroIs235 = (heroPacked & SPECIAL_BIT) !== 0;
    const heroIsLeopard = ((heroPacked >> CAT_SHIFT) & CAT_MASK) === 6;
    const heroScore = heroPacked & SCORE_MASK;

    // Build remaining 49-card deck
    const remaining = new Int8Array(49);
    let idx = 0;
    const h0 = heroCardIds[0], h1 = heroCardIds[1], h2 = heroCardIds[2];
    for (let id = 0; id < 52; id++) {
      if (id !== h0 && id !== h1 && id !== h2) {
        remaining[idx++] = id;
      }
    }

    const cardsNeeded = oppCount * 3;
    let wins = 0;
    let ties = 0;
    let losses = 0;
    let special235Wins = 0;
    let eatenBy235 = 0;

    // Track what opponent categories beat the hero
    const lostToCategory = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };

    for (let t = 0; t < trials; t++) {
      // Partial Fisher-Yates shuffle for only cardsNeeded elements
      for (let i = 0; i < cardsNeeded; i++) {
        const j = i + Math.floor(Math.random() * (49 - i));
        const tmp = remaining[i];
        remaining[i] = remaining[j];
        remaining[j] = tmp;
      }

      let anyOppLeopard = false;
      let anyOpp235 = false;
      let maxOppScore = -1;
      let maxOppCat = 1;

      for (let o = 0; o < oppCount; o++) {
        const base = o * 3;
        const oppPacked = Rules.evaluateCardIdsFast(
          remaining[base],
          remaining[base + 1],
          remaining[base + 2]
        );
        const oppCat = (oppPacked >> CAT_SHIFT) & CAT_MASK;
        const oppScore = oppPacked & SCORE_MASK;

        if (oppCat === 6) anyOppLeopard = true;
        if ((oppPacked & SPECIAL_BIT) !== 0) anyOpp235 = true;
        if (oppScore > maxOppScore) {
          maxOppScore = oppScore;
          maxOppCat = oppCat;
        }
      }

      // Apply classic multi-way showdown rule:
      // If both Leopard and 235 are present at the table, 235 wins!
      const tableHasLeopard = heroIsLeopard || anyOppLeopard;
      const tableHas235 = heroIs235 || anyOpp235;

      if (tableHasLeopard && tableHas235) {
        if (heroIs235) {
          if (anyOpp235) {
            ties++;
          } else {
            wins++;
            special235Wins++;
          }
        } else {
          losses++;
          lostToCategory[1]++; // beaten by 235 (high card category)
          if (heroIsLeopard) eatenBy235++;
        }
        continue;
      }

      if (heroScore > maxOppScore) {
        wins++;
      } else if (heroScore === maxOppScore) {
        ties++;
      } else {
        losses++;
        lostToCategory[maxOppCat]++;
      }
    }

    return {
      heroEval,
      numOpponents: oppCount,
      iterations: trials,
      wins,
      ties,
      losses,
      winRate: wins / trials,
      tieRate: ties / trials,
      lossRate: losses / trials,
      equity: (wins + ties * 0.5) / trials,
      special235Wins,
      eatenBy235,
      lostToCategory
    };
  }

  /**
   * Simulate N random 3-card deals to compare empirical hand distribution
   * with exact combinatorial probabilities.
   */
  function simulateHandDistribution(iterations) {
    const trials = Math.max(1000, Math.min(500000, iterations || 50000));
    const deck = new Int8Array(52);
    for (let i = 0; i < 52; i++) deck[i] = i;

    const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    let special235Count = 0;

    for (let t = 0; t < trials; t++) {
      for (let i = 0; i < 3; i++) {
        const j = i + Math.floor(Math.random() * (52 - i));
        const tmp = deck[i];
        deck[i] = deck[j];
        deck[j] = tmp;
      }
      const packed = Rules.evaluateCardIdsFast(deck[0], deck[1], deck[2]);
      const cat = (packed >> CAT_SHIFT) & CAT_MASK;
      counts[cat]++;
      if ((packed & SPECIAL_BIT) !== 0) special235Count++;
    }

    return {
      iterations: trials,
      counts,
      special235Count
    };
  }

  const ZhajinhuaSimulator = {
    simulateHandWinRate,
    simulateHandDistribution
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ZhajinhuaSimulator;
  } else {
    global.ZhajinhuaSimulator = ZhajinhuaSimulator;
  }
})(typeof window !== 'undefined' ? window : globalThis);
