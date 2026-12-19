(function () {
  'use strict';

  const Rules = window.ZhajinhuaRules;
  const Sim = window.ZhajinhuaSimulator;
  const AI = window.ZhajinhuaAI;
  const Sound = window.ZhajinhuaSound;

  const ANTE = 10;
  const STAKE_TIERS = [10, 20, 50, 100];
  const MAX_ROUNDS = 10;
  const STARTING_CHIPS = 1000;

  // ===================== APP STATE =====================
  const state = {
    activeTab: 'room',
    soundOn: true,
    helperOn: true,
    choosingCompareTarget: false,
    aiTimer: null,
    stats: {
      handsPlayed: 0,
      handsWon: 0,
      netProfit: 0
    },
    game: {
      phase: 'idle', // 'idle' | 'playing' | 'round_over'
      dealerIndex: 0,
      turnIndex: 0,
      roundNumber: 1,
      turnsInRound: 0,
      currentStake: ANTE,
      pot: 0,
      stakeTiers: STAKE_TIERS,
      players: [],
      logs: [],
      lastCompareBanner: null,
      showdownRevealedIds: new Set(),
      winnerIds: new Set()
    },
    sim: {
      selectedIds: [0, 13, 26], // default: 2♠ 2♥ 2♣? No, let's pick A♠ K♠ Q♠ -> ids 12, 11, 10
      opponents: 3,
      iterations: 20000,
      lastResult: null,
      distIterations: 50000,
      lastDist: null
    }
  };

  // Default simulator hand: ♠A ♠K ♠Q (ids: 12, 11, 10)
  state.sim.selectedIds = [12, 11, 10];

  // ===================== INIT PLAYERS =====================
  function initPlayers() {
    state.game.players = [
      {
        id: 0,
        name: '你',
        tag: '玩家',
        avatar: '🧑',
        isHuman: true,
        chips: STARTING_CHIPS,
        cards: [],
        hasSeen: false,
        folded: false,
        out: false,
        totalBet: 0,
        lastBubble: '',
        bubbleType: ''
      },
      ...AI.AI_PROFILES.map(profile => ({
        id: profile.id,
        name: profile.name,
        tag: profile.tag,
        avatar: profile.avatar,
        isHuman: false,
        profile,
        chips: STARTING_CHIPS,
        cards: [],
        hasSeen: false,
        folded: false,
        out: false,
        totalBet: 0,
        lastBubble: '',
        bubbleType: ''
      }))
    ];
  }

  // ===================== GAME ENGINE =====================
  function addLog(text, type) {
    state.game.logs.unshift({ text, type: type || 'info', time: new Date().toLocaleTimeString('zh-CN', { hour12: false }) });
    if (state.game.logs.length > 40) state.game.logs.pop();
  }

  function clearAiTimer() {
    if (state.aiTimer) {
      clearTimeout(state.aiTimer);
      state.aiTimer = null;
    }
  }

  function getActivePlayers() {
    return state.game.players.filter(p => !p.folded && !p.out);
  }

  function startNewHand() {
    clearAiTimer();
    const g = state.game;
    state.choosingCompareTarget = false;
    g.lastCompareBanner = null;
    g.showdownRevealedIds = new Set();
    g.winnerIds = new Set();

    // Auto-rebuy AI if below ante
    g.players.forEach(p => {
      if (!p.isHuman && p.chips < ANTE) {
        p.chips = STARTING_CHIPS;
        addLog(`${p.name} 筹码不足，重新买入 ${STARTING_CHIPS} 筹码`, 'system');
      }
    });

    const human = g.players[0];
    if (human.chips < ANTE) {
      addLog('你的筹码不足底注，请点击「补充筹码」继续游戏。', 'warn');
      renderGame();
      return;
    }

    // Rotate dealer
    if (state.stats.handsPlayed > 0) {
      g.dealerIndex = (g.dealerIndex + 1) % g.players.length;
    }

    const deck = Rules.shuffleDeck(Rules.FULL_DECK);
    let cardCursor = 0;

    g.pot = 0;
    g.currentStake = ANTE;
    g.roundNumber = 1;
    g.turnsInRound = 0;
    g.phase = 'playing';

    g.players.forEach(p => {
      p.cards = Rules.sortCardsForDisplay([deck[cardCursor++], deck[cardCursor++], deck[cardCursor++]]);
      p.hasSeen = false;
      p.folded = false;
      p.out = false;
      p.totalBet = 0;
      p.lastBubble = `底注 ${ANTE}`;
      p.bubbleType = 'neutral';

      const antePaid = Math.min(p.chips, ANTE);
      p.chips -= antePaid;
      p.totalBet += antePaid;
      g.pot += antePaid;
    });

    g.turnIndex = (g.dealerIndex + 1) % g.players.length;

    Sound.deal();
    addLog(`=== 新局开始！庄家：${g.players[g.dealerIndex].name}，每人下底注 ${ANTE} ===`, 'system');

    renderGame();
    scheduleNextTurnIfAi();
  }

  function getCallCost(player) {
    return player.hasSeen ? state.game.currentStake * 2 : state.game.currentStake;
  }

  function getCompareCost() {
    return state.game.currentStake * 2;
  }

  function performPeek(player) {
    if (player.hasSeen || player.folded || state.game.phase !== 'playing') return;
    player.hasSeen = true;
    player.lastBubble = '看牌';
    player.bubbleType = 'peek';
    Sound.flip();
    addLog(`${player.name} 选择了看牌`, 'info');
    renderGame();
  }

  function performFold(player) {
    if (player.folded || state.game.phase !== 'playing') return;
    player.folded = true;
    player.lastBubble = '弃牌';
    player.bubbleType = 'fold';
    state.choosingCompareTarget = false;
    Sound.fold();
    addLog(`${player.name} 弃牌`, 'fold');

    const active = getActivePlayers();
    if (active.length === 1) {
      finishHandByLastStanding(active[0]);
      return;
    }
    advanceTurn();
  }

  function performCall(player) {
    if (player.folded || state.game.phase !== 'playing') return;
    const g = state.game;
    const cost = getCallCost(player);
    const actual = Math.min(player.chips, cost);
    player.chips -= actual;
    player.totalBet += actual;
    g.pot += actual;

    const isAllIn = actual < cost || player.chips === 0;
    const actionLabel = player.hasSeen ? '跟注' : '闷跟';
    player.lastBubble = isAllIn ? `全下 ${actual}` : `${actionLabel} ${actual}`;
    player.bubbleType = isAllIn ? 'raise' : 'call';
    Sound.chip();
    addLog(`${player.name} ${player.lastBubble}（底池 ${g.pot}）`, 'bet');

    if (isAllIn) {
      addLog(`${player.name} 筹码已全下，触发全体亮牌比大小！`, 'compare');
      finishHandByShowdown('全下开牌');
      return;
    }

    advanceTurn();
  }

  function performRaise(player, newTier) {
    if (player.folded || state.game.phase !== 'playing') return;
    const g = state.game;
    if (newTier <= g.currentStake) return;
    const cost = player.hasSeen ? newTier * 2 : newTier;
    if (player.chips < cost) return;

    g.currentStake = newTier;
    player.chips -= cost;
    player.totalBet += cost;
    g.pot += cost;

    const actionLabel = player.hasSeen ? '加注' : '闷加';
    player.lastBubble = `${actionLabel} ${cost}`;
    player.bubbleType = 'raise';
    Sound.chip();
    addLog(`${player.name} ${actionLabel}到单注 ${newTier}，投入 ${cost}（底池 ${g.pot}）`, 'raise');

    advanceTurn();
  }

  function performCompare(initiator, target) {
    const g = state.game;
    if (g.phase !== 'playing' || initiator.folded || target.folded) return;
    state.choosingCompareTarget = false;

    const cost = getCompareCost();
    const actual = Math.min(initiator.chips, cost);
    initiator.chips -= actual;
    initiator.totalBet += actual;
    g.pot += actual;

    Sound.compare();
    const result = Rules.compareForChallenge(initiator.cards, target.cards);
    const winner = result.winner === 'initiator' ? initiator : target;
    const loser = result.winner === 'initiator' ? target : initiator;

    loser.folded = true;
    loser.lastBubble = '比牌落败';
    loser.bubbleType = 'fold';
    winner.lastBubble = '比牌胜出！';
    winner.bubbleType = 'win';

    // Reveal compared hands if human participated
    if (initiator.isHuman || target.isHuman) {
      g.showdownRevealedIds.add(initiator.id);
      g.showdownRevealedIds.add(target.id);
    }

    const tieNote = result.isTie ? '（同牌型同点数，主动发起比牌方判负）' : '';
    const specialNote = result.specialTriggered ? ' ⚡ 触发【235 吃豹子】！' : '';

    let bannerText = `${initiator.name} 发起与 ${target.name} 比牌（投入 ${actual}）：${winner.name} 胜出！${tieNote}${specialNote}`;
    if (initiator.isHuman || target.isHuman) {
      bannerText += ` [${initiator.name}: ${result.evalInit.detail} vs ${target.name}: ${result.evalTgt.detail}]`;
    }

    g.lastCompareBanner = {
      text: bannerText,
      special: result.specialTriggered,
      winnerName: winner.name
    };
    addLog(bannerText, result.specialTriggered ? 'special' : 'compare');

    const active = getActivePlayers();
    if (active.length === 1) {
      finishHandByLastStanding(active[0]);
      return;
    }

    advanceTurn();
  }

  function advanceTurn() {
    const g = state.game;
    const active = getActivePlayers();
    if (active.length <= 1) {
      if (active.length === 1) finishHandByLastStanding(active[0]);
      return;
    }

    g.turnsInRound++;
    if (g.turnsInRound >= active.length) {
      g.roundNumber++;
      g.turnsInRound = 0;
      if (g.roundNumber > MAX_ROUNDS) {
        addLog(`已达封顶 ${MAX_ROUNDS} 轮，强制开牌比大小！`, 'system');
        finishHandByShowdown(`第 ${MAX_ROUNDS} 轮封顶开牌`);
        return;
      }
    }

    // Move to next active player
    let next = g.turnIndex;
    for (let i = 0; i < g.players.length; i++) {
      next = (next + 1) % g.players.length;
      if (!g.players[next].folded && !g.players[next].out) {
        g.turnIndex = next;
        break;
      }
    }

    renderGame();
    scheduleNextTurnIfAi();
  }

  function finishHandByLastStanding(winner) {
    clearAiTimer();
    const g = state.game;
    g.phase = 'round_over';
    g.winnerIds = new Set([winner.id]);
    // Reveal all non-folded and human's cards + everyone at end? Keep folded opponents' cards secret unless compared, reveal winner only if showdown; wait: showing all hands lightly or revealing winner? Classic Zhajinhua: if everyone folded, winner doesn't have to show, EXCEPT showing cards in a single-player learning game is way more fun! Let's reveal human's cards and anyone who reached showdown/compare, plus add a "亮出所有底牌" button!
    g.showdownRevealedIds.add(0);

    winner.chips += g.pot;
    winner.lastBubble = `赢走 ${g.pot}！`;
    winner.bubbleType = 'win';

    recordHumanStats(winner.isHuman, g.pot, g.players[0].totalBet);
    addLog(`🏆 ${winner.name} 赢得本局底池 ${g.pot} 筹码！`, 'win');
    if (winner.isHuman) Sound.win(); else Sound.lose();

    renderGame();
  }

  function finishHandByShowdown(reason) {
    clearAiTimer();
    const g = state.game;
    g.phase = 'round_over';
    const active = getActivePlayers();
    const entries = active.map(p => {
      g.showdownRevealedIds.add(p.id);
      return { player: p, evalResult: Rules.evaluateHand(p.cards) };
    });
    g.showdownRevealedIds.add(0);

    const { winners, specialTriggered } = Rules.resolveShowdown(entries);
    const share = Math.floor(g.pot / winners.length);
    let remainder = g.pot - share * winners.length;

    g.winnerIds = new Set(winners.map(w => w.player.id));
    winners.forEach(w => {
      const gain = share + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder--;
      w.player.chips += gain;
      w.player.lastBubble = `赢走 ${gain}！`;
      w.player.bubbleType = 'win';
    });

    const winnerNames = winners.map(w => `${w.player.name}（${w.evalResult.detail}）`).join('、');
    const specialNote = specialTriggered ? ' ⚡ 触发【235 吃豹子】！' : '';
    g.lastCompareBanner = {
      text: `${reason}：${winnerNames} 胜出，赢得底池 ${g.pot}！${specialNote}`,
      special: specialTriggered,
      winnerName: winners[0].player.name
    };
    addLog(`🏆 ${g.lastCompareBanner.text}`, specialTriggered ? 'special' : 'win');

    const humanWon = winners.some(w => w.player.isHuman);
    const humanGain = humanWon ? share : 0;
    recordHumanStats(humanWon, humanGain, g.players[0].totalBet);
    if (humanWon) Sound.win(); else Sound.lose();

    renderGame();
  }

  function recordHumanStats(won, gain, totalBet) {
    state.stats.handsPlayed++;
    if (won) state.stats.handsWon++;
    state.stats.netProfit += (gain - totalBet);
  }

  function scheduleNextTurnIfAi() {
    clearAiTimer();
    const g = state.game;
    if (g.phase !== 'playing') return;
    const current = g.players[g.turnIndex];
    if (!current || current.isHuman) return;

    state.aiTimer = setTimeout(() => {
      if (state.game.phase !== 'playing') return;
      const decision = AI.decideAction(state.game, current);

      if (decision.action === 'peek') {
        performPeek(current);
        // After peeking, AI immediately decides its bet after a short pause
        state.aiTimer = setTimeout(() => {
          if (state.game.phase !== 'playing') return;
          const nextDecision = AI.decideAction(state.game, current);
          executeAiDecision(current, nextDecision);
        }, 550);
        return;
      }

      executeAiDecision(current, decision);
    }, 680);
  }

  function executeAiDecision(player, decision) {
    switch (decision.action) {
      case 'fold':
        performFold(player);
        break;
      case 'raise':
        performRaise(player, decision.raiseTier);
        break;
      case 'compare': {
        const target = state.game.players.find(p => p.id === decision.targetId && !p.folded);
        if (target) {
          performCompare(player, target);
        } else {
          performCall(player);
        }
        break;
      }
      case 'call':
      default:
        performCall(player);
        break;
    }
  }

  // ===================== RENDERING: CARDS =====================
  function renderCardHTML(card, faceUp, mini) {
    const sizeClass = mini ? 'card-mini' : '';
    if (!faceUp || !card) {
      return `
        <div class="playing-card face-down ${sizeClass}">
          <div class="card-back-pattern"></div>
        </div>
      `;
    }
    return `
      <div class="playing-card face-up ${card.color} ${sizeClass}">
        <div class="card-corner top">
          <span class="card-rank">${card.label}</span>
          <span class="card-suit">${card.symbol}</span>
        </div>
        <div class="card-center">${card.symbol}</div>
        <div class="card-corner bottom">
          <span class="card-rank">${card.label}</span>
          <span class="card-suit">${card.symbol}</span>
        </div>
      </div>
    `;
  }

  // ===================== RENDERING: TABLE GAME =====================
  function renderGame() {
    const g = state.game;
    const human = g.players[0];

    // Header stats
    document.getElementById('stat-hands').textContent = state.stats.handsPlayed;
    const winPct = state.stats.handsPlayed > 0
      ? ((state.stats.handsWon / state.stats.handsPlayed) * 100).toFixed(1) + '%'
      : '—';
    document.getElementById('stat-winrate').textContent = winPct;
    const profitEl = document.getElementById('stat-profit');
    profitEl.textContent = (state.stats.netProfit >= 0 ? '+' : '') + state.stats.netProfit;
    profitEl.className = 'stat-val ' + (state.stats.netProfit > 0 ? 'pos' : state.stats.netProfit < 0 ? 'neg' : '');

    // Center table info
    document.getElementById('pot-amount').textContent = g.pot;
    document.getElementById('round-indicator').textContent = g.phase === 'idle'
      ? '等待开局'
      : `第 ${Math.min(g.roundNumber, MAX_ROUNDS)} / ${MAX_ROUNDS} 轮`;
    document.getElementById('stake-indicator').textContent = `单注 ${g.currentStake}（看牌 ${g.currentStake * 2}）`;

    // Compare banner
    const bannerEl = document.getElementById('compare-banner');
    if (g.lastCompareBanner) {
      bannerEl.textContent = g.lastCompareBanner.text;
      bannerEl.className = 'compare-banner show' + (g.lastCompareBanner.special ? ' special' : '');
    } else {
      bannerEl.className = 'compare-banner';
      bannerEl.textContent = '';
    }

    // Render 4 seats
    const seatIds = ['seat-human', 'seat-left', 'seat-top', 'seat-right'];
    g.players.forEach((p, idx) => {
      const el = document.getElementById(seatIds[idx]);
      const isTurn = g.phase === 'playing' && g.turnIndex === idx;
      const isWinner = g.winnerIds.has(p.id);
      const isDealer = g.dealerIndex === idx && g.phase !== 'idle';
      const isCompareSelectable = state.choosingCompareTarget && !p.isHuman && !p.folded && !p.out;

      el.className = [
        'seat',
        idx === 0 ? 'seat-bottom' : '',
        isTurn ? 'is-turn' : '',
        p.folded ? 'is-folded' : '',
        isWinner ? 'is-winner' : '',
        isCompareSelectable ? 'compare-target' : ''
      ].filter(Boolean).join(' ');

      const faceUp = p.isHuman
        ? (p.hasSeen || g.phase === 'round_over')
        : g.showdownRevealedIds.has(p.id);

      const cardsHTML = p.cards.length === 3
        ? p.cards.map(c => renderCardHTML(c, faceUp, !p.isHuman)).join('')
        : [0, 1, 2].map(() => `<div class="playing-card empty-slot ${!p.isHuman ? 'card-mini' : ''}"></div>`).join('');

      let handLabel = '';
      if (p.cards.length === 3 && faceUp) {
        const ev = Rules.evaluateHand(p.cards);
        handLabel = `<span class="hand-badge ${ev.isSpecial235 ? 'special-235' : 'cat-' + ev.category}">${ev.detail}</span>`;
      } else if (p.cards.length === 3 && !p.folded) {
        handLabel = `<span class="hand-badge blind">${p.hasSeen ? '已看牌' : '闷牌中'}</span>`;
      }

      const dealerBadge = isDealer ? '<span class="dealer-badge" title="庄家">庄</span>' : '';
      const bubbleHTML = p.lastBubble
        ? `<div class="action-bubble ${p.bubbleType}">${p.lastBubble}</div>`
        : '';
      const thinkingHTML = (isTurn && !p.isHuman) ? '<span class="thinking-dot">思考中…</span>' : '';
      const selectHintHTML = isCompareSelectable ? '<div class="compare-click-tag">点击与 TA 比牌</div>' : '';

      el.innerHTML = `
        ${bubbleHTML}
        ${selectHintHTML}
        <div class="seat-header">
          <div class="avatar-wrap">
            <span class="avatar">${p.avatar}</span>
            ${dealerBadge}
          </div>
          <div class="player-meta">
            <div class="player-name-row">
              <span class="player-name">${p.name}</span>
              <span class="player-tag">${p.tag}</span>
              ${thinkingHTML}
            </div>
            <div class="player-chips">
              <span class="chip-icon">🪙</span> <strong>${p.chips}</strong>
              ${p.totalBet > 0 ? `<span class="bet-sub">已投 ${p.totalBet}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="seat-cards">${cardsHTML}</div>
        <div class="seat-footer">${handLabel}</div>
      `;

      el.onclick = isCompareSelectable ? () => {
        performCompare(g.players[0], p);
      } : null;
    });

    // Render action controls
    renderControls();

    // Render Live Win-Rate Helper
    renderLiveHelper();

    // Render Logs
    const logList = document.getElementById('game-log-list');
    logList.innerHTML = g.logs.map(item =>
      `<li class="log-item log-${item.type}"><span class="log-time">${item.time}</span> ${item.text}</li>`
    ).join('');
  }

  function renderControls() {
    const g = state.game;
    const human = g.players[0];
    const bar = document.getElementById('action-bar');

    if (g.phase === 'idle' || g.phase === 'round_over') {
      const needRebuy = human.chips < ANTE;
      const allRevealed = g.players.every(p => g.showdownRevealedIds.has(p.id));
      bar.innerHTML = `
        <div class="action-group center">
          ${needRebuy
            ? `<button class="btn btn-gold btn-lg" id="btn-rebuy">🪙 免费补充 1000 筹码</button>`
            : `<button class="btn btn-gold btn-lg" id="btn-deal">🃏 ${g.phase === 'idle' ? '开始发牌' : '再来一局'}</button>`
          }
          ${g.phase === 'round_over' && !allRevealed
            ? `<button class="btn btn-ghost" id="btn-reveal-all">👀 亮出全场底牌</button>`
            : ''
          }
          ${g.phase === 'round_over' && human.cards.length === 3
            ? `<button class="btn btn-ghost" id="btn-send-sim">📊 去模拟器分析这手牌</button>`
            : ''
          }
        </div>
      `;

      const dealBtn = document.getElementById('btn-deal');
      if (dealBtn) dealBtn.onclick = startNewHand;
      const rebuyBtn = document.getElementById('btn-rebuy');
      if (rebuyBtn) rebuyBtn.onclick = () => {
        human.chips = STARTING_CHIPS;
        addLog(`你补充了 ${STARTING_CHIPS} 筹码！`, 'system');
        renderGame();
      };
      const revealBtn = document.getElementById('btn-reveal-all');
      if (revealBtn) revealBtn.onclick = () => {
        g.players.forEach(p => g.showdownRevealedIds.add(p.id));
        renderGame();
      };
      const sendSimBtn = document.getElementById('btn-send-sim');
      if (sendSimBtn) sendSimBtn.onclick = () => sendHandToSimulator(human.cards);
      return;
    }

    // Playing phase
    const isHumanTurn = g.turnIndex === 0 && !human.folded;
    if (human.folded) {
      bar.innerHTML = `<div class="waiting-note">你已弃牌，正在观战本局剩余玩家…</div>`;
      return;
    }

    if (!isHumanTurn) {
      const activeName = g.players[g.turnIndex]?.name || '对手';
      bar.innerHTML = `
        <div class="action-group center">
          ${!human.hasSeen ? `<button class="btn btn-info" id="btn-peek">👀 提前看牌</button>` : ''}
          <span class="waiting-note">等待 <strong>${activeName}</strong> 行动…</span>
        </div>
      `;
      const peekBtn = document.getElementById('btn-peek');
      if (peekBtn) peekBtn.onclick = () => performPeek(human);
      return;
    }

    // Human's turn!
    if (state.choosingCompareTarget) {
      const targets = getActivePlayers().filter(p => !p.isHuman);
      bar.innerHTML = `
        <div class="action-group center">
          <span class="compare-prompt">请选择要比牌的对手（费用 ${Math.min(human.chips, getCompareCost())}）：</span>
          ${targets.map(t => `<button class="btn btn-compare" data-target="${t.id}">⚔️ 比牌：${t.name}</button>`).join('')}
          <button class="btn btn-ghost" id="btn-cancel-compare">取消</button>
        </div>
      `;
      bar.querySelectorAll('[data-target]').forEach(btn => {
        btn.onclick = () => {
          const tid = Number(btn.getAttribute('data-target'));
          const target = g.players.find(p => p.id === tid);
          if (target) performCompare(human, target);
        };
      });
      document.getElementById('btn-cancel-compare').onclick = () => {
        state.choosingCompareTarget = false;
        renderGame();
      };
      return;
    }

    const callCost = getCallCost(human);
    const compareCost = getCompareCost();
    const actualCall = Math.min(human.chips, callCost);
    const isAllInCall = human.chips <= callCost;
    const activeOpponents = getActivePlayers().filter(p => !p.isHuman);
    const canCompare = g.roundNumber >= 2 && activeOpponents.length > 0;
    const raiseTiers = STAKE_TIERS.filter(t => {
      if (t <= g.currentStake) return false;
      const cost = human.hasSeen ? t * 2 : t;
      return human.chips >= cost;
    });

    bar.innerHTML = `
      <div class="action-group">
        ${!human.hasSeen
          ? `<button class="btn btn-info" id="btn-peek">👀 看牌</button>`
          : `<span class="seen-tag">已看牌 (2倍注)</span>`
        }
        <button class="btn btn-primary" id="btn-call">
          🪙 ${isAllInCall ? '全下开牌' : (human.hasSeen ? '跟注' : '闷跟')} ${actualCall}
        </button>
        ${raiseTiers.map(tier => {
          const cost = human.hasSeen ? tier * 2 : tier;
          return `<button class="btn btn-gold" data-raise="${tier}">⬆️ ${human.hasSeen ? '加注' : '闷加'} ${cost}</button>`;
        }).join('')}
        <button class="btn btn-compare" id="btn-compare" ${canCompare ? '' : 'disabled title="第 2 轮起可发起比牌"'}>
          ⚔️ 比牌 ${Math.min(human.chips, compareCost)}${canCompare ? '' : ' (第2轮起)'}
        </button>
        <button class="btn btn-danger" id="btn-fold">🏳️ 弃牌</button>
      </div>
    `;

    const peekBtn = document.getElementById('btn-peek');
    if (peekBtn) peekBtn.onclick = () => performPeek(human);

    document.getElementById('btn-call').onclick = () => performCall(human);
    document.getElementById('btn-fold').onclick = () => performFold(human);

    bar.querySelectorAll('[data-raise]').forEach(btn => {
      btn.onclick = () => performRaise(human, Number(btn.getAttribute('data-raise')));
    });

    const compareBtn = document.getElementById('btn-compare');
    if (compareBtn && canCompare) {
      compareBtn.onclick = () => {
        if (activeOpponents.length === 1) {
          performCompare(human, activeOpponents[0]);
        } else {
          state.choosingCompareTarget = true;
          renderGame();
        }
      };
    }
  }

  function renderLiveHelper() {
    const box = document.getElementById('live-helper-body');
    const g = state.game;
    const human = g.players[0];

    if (!state.helperOn) {
      box.innerHTML = `<div class="helper-muted">已关闭实时胜率辅助（打开右上开关可查看当前手牌胜率与建议）</div>`;
      return;
    }

    if (g.phase === 'idle' || human.cards.length !== 3) {
      box.innerHTML = `<div class="helper-muted">开局发牌并「看牌」后，此处将实时蒙特卡洛计算你对抗剩余对手的胜率。</div>`;
      return;
    }

    if (!human.hasSeen && g.phase === 'playing') {
      box.innerHTML = `
        <div class="helper-muted">
          当前处于<strong>闷牌</strong>状态（跟注半价）。看牌后自动展示实时胜率与牌力建议。
        </div>
      `;
      return;
    }

    const oppCount = Math.max(1, getActivePlayers().filter(p => !p.isHuman).length);
    const ids = human.cards.map(c => c.id);
    const res = Sim.simulateHandWinRate(ids, oppCount, 3500);
    const winPct = (res.winRate * 100).toFixed(1);
    const eqPct = (res.equity * 100).toFixed(1);

    let advice = '';
    if (res.heroEval.isSpecial235) {
      advice = '特殊 235 散牌！常规极弱，但若对手疯狂加注疑似豹子，可伺机比牌反杀。';
    } else if (res.equity >= 0.78) {
      advice = '牌力极强！建议适度加注做大底池，吸引对手跟注或比牌。';
    } else if (res.equity >= 0.52) {
      advice = '中上牌力，对当前剩余人数占优，可稳健跟注或在合适时机比牌。';
    } else if (res.equity >= 0.30) {
      advice = '边缘牌力，注意底池压力，不建议在重注下硬拼。';
    } else {
      advice = '牌力偏弱，建议果断弃牌止损（除非打算小额偷鸡）。';
    }

    box.innerHTML = `
      <div class="helper-grid">
        <div class="helper-metric">
          <span class="hm-label">当前牌型</span>
          <strong class="hm-value">${res.heroEval.detail}</strong>
        </div>
        <div class="helper-metric">
          <span class="hm-label">对剩余 ${oppCount} 家胜率</span>
          <strong class="hm-value highlight">${winPct}%</strong>
        </div>
        <div class="helper-metric">
          <span class="hm-label">综合权益</span>
          <strong class="hm-value">${eqPct}%</strong>
        </div>
      </div>
      <div class="helper-bar-track">
        <div class="helper-bar-fill" style="width:${Math.min(100, res.equity * 100).toFixed(1)}%"></div>
      </div>
      <div class="helper-advice">💡 ${advice}</div>
    `;
  }

  function sendHandToSimulator(cards) {
    state.sim.selectedIds = cards.map(c => c.id);
    switchTab('simulator');
    runHandSimulation();
  }

  // ===================== SIMULATOR CONTROLLER =====================
  function renderSimulatorDeck() {
    const container = document.getElementById('card-picker-grid');
    const selectedSet = new Set(state.sim.selectedIds);
    const ranksDesc = [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];

    let html = '';
    for (let s = 0; s < 4; s++) {
      const suit = Rules.SUITS[s];
      const symbol = Rules.SUIT_SYMBOLS[suit];
      const color = Rules.SUIT_COLORS[suit];
      html += `<div class="picker-row">`;
      for (let i = 0; i < ranksDesc.length; i++) {
        const rank = ranksDesc[i];
        const id = s * 13 + (rank - 2);
        const isSelected = selectedSet.has(id);
        html += `
          <button type="button" class="pick-card ${color} ${isSelected ? 'selected' : ''}" data-card-id="${id}">
            <span>${Rules.RANK_LABELS[rank]}</span><span>${symbol}</span>
          </button>
        `;
      }
      html += `</div>`;
    }
    container.innerHTML = html;

    container.querySelectorAll('.pick-card').forEach(btn => {
      btn.onclick = () => {
        const id = Number(btn.getAttribute('data-card-id'));
        const idx = state.sim.selectedIds.indexOf(id);
        if (idx >= 0) {
          state.sim.selectedIds.splice(idx, 1);
        } else if (state.sim.selectedIds.length < 3) {
          state.sim.selectedIds.push(id);
        } else {
          // Replace oldest card for quick testing
          state.sim.selectedIds.shift();
          state.sim.selectedIds.push(id);
        }
        renderSelectedSlots();
        renderSimulatorDeck();
        if (state.sim.selectedIds.length === 3) {
          runHandSimulation();
        } else {
          renderSimEmptyState();
        }
      };
    });
  }

  function renderSelectedSlots() {
    const wrap = document.getElementById('sim-selected-cards');
    const badgeWrap = document.getElementById('sim-hand-badge');
    const cards = state.sim.selectedIds.map(id => Rules.getCardById(id));

    let html = '';
    for (let i = 0; i < 3; i++) {
      if (cards[i]) {
        html += renderCardHTML(cards[i], true, false);
      } else {
        html += `<div class="playing-card empty-slot"><span>选牌</span></div>`;
      }
    }
    wrap.innerHTML = html;

    if (cards.length === 3) {
      const ev = Rules.evaluateHand(cards);
      badgeWrap.innerHTML = `<span class="hand-badge lg ${ev.isSpecial235 ? 'special-235' : 'cat-' + ev.category}">${ev.detail}</span>`;
    } else {
      badgeWrap.innerHTML = `<span class="hand-badge blind">还需选择 ${3 - cards.length} 张牌</span>`;
    }
  }

  function renderSimEmptyState() {
    document.getElementById('sim-results-panel').innerHTML = `
      <div class="sim-placeholder">请在左侧选择 3 张手牌，或点击上方预设组合开始胜率模拟。</div>
    `;
  }

  function runHandSimulation() {
    if (state.sim.selectedIds.length !== 3) {
      renderSimEmptyState();
      return;
    }

    const t0 = performance.now();
    const res = Sim.simulateHandWinRate(state.sim.selectedIds, state.sim.opponents, state.sim.iterations);
    const elapsed = Math.max(1, Math.round(performance.now() - t0));
    state.sim.lastResult = res;

    const winP = (res.winRate * 100).toFixed(2);
    const tieP = (res.tieRate * 100).toFixed(2);
    const lossP = (res.lossRate * 100).toFixed(2);
    const eqP = (res.equity * 100).toFixed(2);

    // Special 235 note
    let specialBox = '';
    if (res.heroEval.isSpecial235) {
      const rate = ((res.special235Wins / res.iterations) * 100).toFixed(3);
      specialBox = `
        <div class="special-callout">
          ⚡ <strong>235 吃豹子触发</strong>：在 ${res.iterations.toLocaleString()} 次模拟中，反杀豹子 <strong>${res.special235Wins}</strong> 次（${rate}%）
        </div>
      `;
    } else if (res.heroEval.category === Rules.HAND_CATEGORIES.LEOPARD) {
      const rate = ((res.eatenBy235 / res.iterations) * 100).toFixed(3);
      specialBox = `
        <div class="special-callout warn">
          ⚡ <strong>被 235 反杀统计</strong>：在 ${res.iterations.toLocaleString()} 次模拟中，遇到异花 235 被吃 <strong>${res.eatenBy235}</strong> 次（${rate}%）
        </div>
      `;
    }

    // Breakdown of what beat hero
    const categoriesDesc = [6, 5, 4, 3, 2, 1];
    const lossBreakdownHTML = categoriesDesc.map(cat => {
      const cnt = res.lostToCategory[cat] || 0;
      const pct = ((cnt / res.iterations) * 100).toFixed(2);
      const barW = res.losses > 0 ? ((cnt / res.losses) * 100).toFixed(1) : 0;
      const label = cat === 1 && res.heroEval.category === 6 ? '特殊235' : Rules.CATEGORY_NAMES[cat];
      return `
        <div class="loss-row">
          <span class="loss-name">${label}</span>
          <div class="loss-bar-bg"><div class="loss-bar-fill" style="width:${barW}%"></div></div>
          <span class="loss-val">${pct}% <small>(${cnt.toLocaleString()})</small></span>
        </div>
      `;
    }).join('');

    document.getElementById('sim-results-panel').innerHTML = `
      <div class="sim-kpi-grid">
        <div class="kpi-card win">
          <span class="kpi-label">胜率 (Win)</span>
          <strong class="kpi-num">${winP}%</strong>
          <span class="kpi-sub">${res.wins.toLocaleString()} 局</span>
        </div>
        <div class="kpi-card tie">
          <span class="kpi-label">平局 (Tie)</span>
          <strong class="kpi-num">${tieP}%</strong>
          <span class="kpi-sub">${res.ties.toLocaleString()} 局</span>
        </div>
        <div class="kpi-card loss">
          <span class="kpi-label">败率 (Loss)</span>
          <strong class="kpi-num">${lossP}%</strong>
          <span class="kpi-sub">${res.losses.toLocaleString()} 局</span>
        </div>
        <div class="kpi-card equity">
          <span class="kpi-label">综合权益 (Equity)</span>
          <strong class="kpi-num">${eqP}%</strong>
          <span class="kpi-sub">对抗 ${res.numOpponents} 家 · ${elapsed}ms</span>
        </div>
      </div>

      <div class="stacked-bar">
        <div class="sb-win" style="width:${winP}%" title="胜率 ${winP}%"></div>
        <div class="sb-tie" style="width:${tieP}%" title="平局 ${tieP}%"></div>
        <div class="sb-loss" style="width:${lossP}%" title="败率 ${lossP}%"></div>
      </div>

      ${specialBox}

      <div class="loss-breakdown">
        <h4>主要失利来源（对手获胜牌型占总模拟比例）</h4>
        ${lossBreakdownHTML}
      </div>
    `;
  }

  function renderDistributionTable(distResult, elapsedMs) {
    const tbody = document.getElementById('dist-table-body');
    const summary = document.getElementById('dist-summary');

    if (distResult) {
      summary.textContent = `已完成 ${distResult.iterations.toLocaleString()} 手随机发牌模拟（耗时 ${elapsedMs}ms），以下对比精确组合数学概率：`;
    } else {
      summary.textContent = '一副 52 张扑克牌任选 3 张共有 C(52, 3) = 22,100 种等可能组合。点击右侧按钮可运行蒙特卡洛模拟验证。';
    }

    const rows = Rules.EXACT_STATS.map(item => {
      const exactPct = (item.count / item.total) * 100;
      let simCountCell = '—';
      let simPctCell = '—';
      let diffCell = '—';

      if (distResult) {
        const sc = distResult.counts[item.category] || 0;
        const sp = (sc / distResult.iterations) * 100;
        const diff = sp - exactPct;
        simCountCell = sc.toLocaleString();
        simPctCell = sp.toFixed(3) + '%';
        diffCell = `<span class="${Math.abs(diff) < 0.25 ? 'diff-ok' : 'diff-warn'}">${diff >= 0 ? '+' : ''}${diff.toFixed(3)}%</span>`;
      }

      return `
        <tr>
          <td><span class="cat-dot cat-${item.category}"></span><strong>${item.name}</strong></td>
          <td>${item.count.toLocaleString()} / 22,100</td>
          <td><strong>${exactPct.toFixed(3)}%</strong></td>
          <td>${simCountCell}</td>
          <td>${simPctCell}</td>
          <td>${diffCell}</td>
        </tr>
      `;
    });

    // Special 235 sub-row
    const exact235Pct = (60 / 22100) * 100;
    let s235Cnt = '—', s235Pct = '—', s235Diff = '—';
    if (distResult) {
      const sc = distResult.special235Count;
      const sp = (sc / distResult.iterations) * 100;
      const diff = sp - exact235Pct;
      s235Cnt = sc.toLocaleString();
      s235Pct = sp.toFixed(3) + '%';
      s235Diff = `<span class="${Math.abs(diff) < 0.1 ? 'diff-ok' : 'diff-warn'}">${diff >= 0 ? '+' : ''}${diff.toFixed(3)}%</span>`;
    }

    rows.push(`
      <tr class="special-row">
        <td><span class="cat-dot special"></span><strong>其中：异花 235（吃豹子）</strong></td>
        <td>60 / 22,100</td>
        <td><strong>${exact235Pct.toFixed(3)}%</strong></td>
        <td>${s235Cnt}</td>
        <td>${s235Pct}</td>
        <td>${s235Diff}</td>
      </tr>
    `);

    tbody.innerHTML = rows.join('');
  }

  function runDistributionSim() {
    const t0 = performance.now();
    const res = Sim.simulateHandDistribution(state.sim.distIterations);
    const elapsed = Math.max(1, Math.round(performance.now() - t0));
    state.sim.lastDist = res;
    renderDistributionTable(res, elapsed);
  }

  // ===================== NAVIGATION & EVENTS =====================
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
    });
    const roomView = document.getElementById('view-room');
    if (roomView) roomView.classList.toggle('hidden', tabName !== 'room');
    document.getElementById('view-game').classList.toggle('hidden', tabName !== 'game');
    document.getElementById('view-simulator').classList.toggle('hidden', tabName !== 'simulator');
    if (tabName === 'simulator') {
      renderSelectedSlots();
      renderSimulatorDeck();
    }
  }

  function bindEvents() {
    // Tabs
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.onclick = () => switchTab(btn.getAttribute('data-tab'));
    });

    // Sound toggle
    const soundBtn = document.getElementById('btn-toggle-sound');
    soundBtn.onclick = () => {
      state.soundOn = !state.soundOn;
      Sound.setEnabled(state.soundOn);
      soundBtn.textContent = state.soundOn ? '🔊 音效开' : '🔇 音效关';
    };

    // Helper toggle
    const helperToggle = document.getElementById('toggle-live-helper');
    helperToggle.checked = state.helperOn;
    helperToggle.onchange = () => {
      state.helperOn = helperToggle.checked;
      renderLiveHelper();
    };

    // Reset table chips
    document.getElementById('btn-reset-game').onclick = () => {
      clearAiTimer();
      initPlayers();
      state.game.phase = 'idle';
      state.game.pot = 0;
      state.game.logs = [];
      state.game.lastCompareBanner = null;
      state.stats = { handsPlayed: 0, handsWon: 0, netProfit: 0 };
      addLog('牌桌已重置，所有玩家筹码恢复为 1000。', 'system');
      renderGame();
    };

    // Rules modal
    const modal = document.getElementById('rules-modal');
    document.getElementById('btn-open-rules').onclick = () => modal.classList.remove('hidden');
    document.getElementById('btn-close-rules').onclick = () => modal.classList.add('hidden');
    modal.onclick = (e) => { if (e.target === modal) modal.classList.add('hidden'); };

    // Simulator controls
    const oppRange = document.getElementById('sim-opp-range');
    const oppLabel = document.getElementById('sim-opp-val');
    oppRange.value = state.sim.opponents;
    oppLabel.textContent = state.sim.opponents;
    oppRange.oninput = () => {
      state.sim.opponents = Number(oppRange.value);
      oppLabel.textContent = state.sim.opponents;
      if (state.sim.selectedIds.length === 3) runHandSimulation();
    };

    const iterSelect = document.getElementById('sim-iter-select');
    iterSelect.value = String(state.sim.iterations);
    iterSelect.onchange = () => {
      state.sim.iterations = Number(iterSelect.value);
      if (state.sim.selectedIds.length === 3) runHandSimulation();
    };

    document.getElementById('btn-run-sim').onclick = runHandSimulation;

    // Presets
    const presets = {
      random: () => {
        const deck = Rules.shuffleDeck(Rules.FULL_DECK);
        return [deck[0].id, deck[1].id, deck[2].id];
      },
      leopardA: () => [12, 25, 38],     // ♠A ♥A ♣A
      sfAKQ: () => [12, 11, 10],        // ♠A ♠K ♠Q
      sfA23: () => [25, 13, 14],        // ♥A ♥2 ♥3
      special235: () => [0, 14, 29],    // ♠2 ♥3 ♣5
      flush: () => [25, 22, 19],        // ♥A ♥J ♥8
      pairA: () => [12, 25, 37],        // ♠A ♥A ♣K
      clear: () => []
    };

    document.querySelectorAll('[data-preset]').forEach(btn => {
      btn.onclick = () => {
        const key = btn.getAttribute('data-preset');
        if (!presets[key]) return;
        state.sim.selectedIds = presets[key]();
        renderSelectedSlots();
        renderSimulatorDeck();
        if (state.sim.selectedIds.length === 3) {
          runHandSimulation();
        } else {
          renderSimEmptyState();
        }
      };
    });

    // Distribution simulator
    const distSelect = document.getElementById('dist-iter-select');
    distSelect.value = String(state.sim.distIterations);
    distSelect.onchange = () => {
      state.sim.distIterations = Number(distSelect.value);
    };
    document.getElementById('btn-run-dist').onclick = runDistributionSim;
  }

  // ===================== BOOTSTRAP =====================
  document.addEventListener('DOMContentLoaded', () => {
    initPlayers();
    addLog('欢迎来到扎金花经典牌桌！点击下方「开始发牌」开局。', 'system');
    bindEvents();
    renderGame();
    renderSelectedSlots();
    renderSimulatorDeck();
    runHandSimulation();
    renderDistributionTable(null, 0);
    if (window.ZhajinhuaRoom) {
      window.ZhajinhuaRoom.init();
    }
    switchTab('room');
  });
})();
