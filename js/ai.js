(function (global) {
  'use strict';

  const Rules = global.ZhajinhuaRules;

  /**
   * AI player definitions with distinct play styles.
   */
  const AI_PROFILES = [
    {
      id: 1,
      name: '老王',
      tag: '稳健派',
      avatar: '🧔',
      bluffRate: 0.08,
      blindStayProb: 0.38,
      aggression: 0.35,
      compareEagerness: 0.42,
      foldSensitivity: 1.15
    },
    {
      id: 2,
      name: '小美',
      tag: '偷鸡王',
      avatar: '👩',
      bluffRate: 0.30,
      blindStayProb: 0.62,
      aggression: 0.65,
      compareEagerness: 0.30,
      foldSensitivity: 0.85
    },
    {
      id: 3,
      name: '阿强',
      tag: '激进派',
      avatar: '😎',
      bluffRate: 0.18,
      blindStayProb: 0.50,
      aggression: 0.78,
      compareEagerness: 0.60,
      foldSensitivity: 0.78
    }
  ];

  /**
   * Estimate hand strength on a 0.0 .. 1.0 scale for AI decision-making.
   */
  function estimateHandStrength(evalResult) {
    const cat = evalResult.category;
    const ranks = evalResult.ranks;

    if (evalResult.isSpecial235) {
      // Very weak normally, slight speculative value against heavy raising (possible Leopard)
      return 0.16;
    }

    switch (cat) {
      case Rules.HAND_CATEGORIES.LEOPARD:
        return 0.96 + (ranks[0] - 2) / 300;
      case Rules.HAND_CATEGORIES.STRAIGHT_FLUSH:
        return 0.92 + (ranks[0] - 2) / 350;
      case Rules.HAND_CATEGORIES.FLUSH:
        return 0.80 + (ranks[0] - 5) / 90;
      case Rules.HAND_CATEGORIES.STRAIGHT:
        return 0.72 + (ranks[0] - 4) / 110;
      case Rules.HAND_CATEGORIES.PAIR: {
        // Pair of 2s (~0.45) to Pair of Aces (~0.69)
        const pairRank = ranks[0];
        const kicker = ranks[1];
        return 0.44 + ((pairRank - 2) / 12) * 0.22 + ((kicker - 2) / 12) * 0.03;
      }
      case Rules.HAND_CATEGORIES.HIGH_CARD:
      default: {
        // High card 7-high (~0.08) to A-K-J (~0.40)
        const hi = ranks[0];
        const mid = ranks[1];
        return 0.06 + ((hi - 5) / 9) * 0.26 + ((mid - 3) / 10) * 0.08;
      }
    }
  }

  /**
   * Decide the next action for an AI player.
   * Returns { action: 'peek' | 'call' | 'raise' | 'compare' | 'fold', raiseTier?: number, targetId?: number }
   */
  function decideAction(state, player) {
    const profile = player.profile;
    const activeOpponents = state.players.filter(p => !p.folded && !p.out && p.id !== player.id);
    const numOpponents = activeOpponents.length;
    const canCompare = state.roundNumber >= 2 && numOpponents > 0;
    const nextTier = state.stakeTiers.find(t => t > state.currentStake) || null;
    const callCost = player.hasSeen ? state.currentStake * 2 : state.currentStake;
    const compareCost = state.currentStake * 2;

    // 1. If not yet peeked (闷牌), decide whether to stay blind or peek
    if (!player.hasSeen) {
      const stakePressure = state.currentStake / 100; // 0.1 .. 1.0
      const roundPressure = (state.roundNumber - 1) * 0.14;
      const stayBlindChance = Math.max(
        0.05,
        profile.blindStayProb - stakePressure * 0.45 - roundPressure
      );

      if (player.chips < callCost) {
        return { action: 'peek' };
      }

      if (Math.random() < stayBlindChance && state.roundNumber <= 4) {
        // Stay blind: call, occasional blind raise, or blind compare
        if (nextTier && player.chips >= nextTier && Math.random() < profile.aggression * 0.25) {
          return { action: 'raise', raiseTier: nextTier };
        }
        if (canCompare && state.roundNumber >= 3 && player.chips >= compareCost && Math.random() < 0.2) {
          const target = pickCompareTarget(activeOpponents);
          return { action: 'compare', targetId: target.id };
        }
        return { action: 'call' };
      }

      // Otherwise peek first (in Zhajinhua, peeking doesn't end the turn)
      return { action: 'peek' };
    }

    // 2. Player has seen cards -> evaluate hand strength
    const evalResult = Rules.evaluateHand(player.cards);
    const rawStrength = estimateHandStrength(evalResult);

    // Adjust perceived strength by number of remaining opponents
    const multiOppPenalty = (numOpponents - 1) * 0.06;
    const effectiveStrength = Math.max(0.02, rawStrength - multiOppPenalty);

    // Pressure from current stake & round
    const potOddsPressure = (state.currentStake / 100) * 0.28 * profile.foldSensitivity;
    const roundFatigue = Math.max(0, state.roundNumber - 2) * 0.04;
    const callThreshold = 0.26 + potOddsPressure + roundFatigue;

    // Special 235 intuition: if stake is maxed out (maybe someone has a Leopard), small chance to stay & compare!
    if (evalResult.isSpecial235 && state.currentStake >= 50 && Math.random() < 0.35) {
      if (canCompare && player.chips >= compareCost) {
        const target = pickCompareTarget(activeOpponents, true);
        return { action: 'compare', targetId: target.id };
      }
      if (player.chips >= callCost) {
        return { action: 'call' };
      }
    }

    // Low chips check: if cannot afford normal call
    if (player.chips <= callCost) {
      if (effectiveStrength >= 0.48 || (effectiveStrength >= 0.35 && state.pot >= 200)) {
        // Go all-in compare / call
        if (canCompare) {
          return { action: 'compare', targetId: pickCompareTarget(activeOpponents).id };
        }
        return { action: 'call' };
      }
      return { action: 'fold' };
    }

    // Monster hand (>= Flush or high Straight)
    if (rawStrength >= 0.72) {
      const canRaise = nextTier && player.chips >= nextTier * 2;
      if (canRaise && Math.random() < 0.45 + profile.aggression * 0.35) {
        return { action: 'raise', raiseTier: nextTier };
      }
      if (canCompare && state.roundNumber >= 4 && Math.random() < 0.35 + profile.compareEagerness * 0.3) {
        return { action: 'compare', targetId: pickCompareTarget(activeOpponents).id };
      }
      return { action: 'call' };
    }

    // Medium-strong hand (Pair or high Ace/King)
    if (effectiveStrength >= callThreshold) {
      const canRaise = nextTier && player.chips >= nextTier * 2;
      if (rawStrength >= 0.56 && canRaise && Math.random() < profile.aggression * 0.28) {
        return { action: 'raise', raiseTier: nextTier };
      }
      if (canCompare && (state.roundNumber >= 3 || state.currentStake >= 50)) {
        const compareProb = profile.compareEagerness * 0.55 + (state.roundNumber >= 5 ? 0.25 : 0);
        if (Math.random() < compareProb && player.chips >= compareCost) {
          return { action: 'compare', targetId: pickCompareTarget(activeOpponents).id };
        }
      }
      return { action: 'call' };
    }

    // Weak hand -> chance to bluff, otherwise fold
    const bluffChance = profile.bluffRate * (state.currentStake <= 20 ? 1.0 : 0.45) * (numOpponents <= 2 ? 1.1 : 0.6);
    if (Math.random() < bluffChance) {
      const canRaise = nextTier && player.chips >= nextTier * 2;
      if (canRaise && Math.random() < 0.55) {
        return { action: 'raise', raiseTier: nextTier };
      }
      return { action: 'call' };
    }

    return { action: 'fold' };
  }

  function pickCompareTarget(opponents, preferAggressive) {
    if (opponents.length === 1) return opponents[0];
    if (preferAggressive) {
      // Pick opponent who put in the most chips
      return opponents.slice().sort((a, b) => b.totalBet - a.totalBet)[0];
    }
    // Prefer seen opponents or random
    const seen = opponents.filter(o => o.hasSeen);
    const pool = seen.length > 0 ? seen : opponents;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  global.ZhajinhuaAI = {
    AI_PROFILES,
    estimateHandStrength,
    decideAction
  };
})(window);
