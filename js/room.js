(function (global) {
  'use strict';

  const Sound = global.ZhajinhuaSound;
  const STORAGE_NAME_KEY = 'zhajinhua_nickname';
  const STORAGE_SESSION_KEY = 'zhajinhua_room_session';

  const roomUI = {
    code: null,
    playerId: null,
    room: null,
    serverInfo: null,
    eventSource: null,
    choosingCompare: false,
    settleSelectedIds: new Set(),
    compareSpecial235: false,
    showSettings: false,
    toastTimer: null
  };

  function isFileProtocol() {
    return window.location.protocol === 'file:';
  }

  function loadSavedName() {
    try { return localStorage.getItem(STORAGE_NAME_KEY) || ''; } catch (_) { return ''; }
  }

  function saveName(name) {
    try { localStorage.setItem(STORAGE_NAME_KEY, name); } catch (_) {}
  }

  function loadSavedSession() {
    try {
      const raw = localStorage.getItem(STORAGE_SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function saveSession(code, playerId) {
    try {
      localStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify({ code, playerId }));
    } catch (_) {}
  }

  function clearSession() {
    try { localStorage.removeItem(STORAGE_SESSION_KEY); } catch (_) {}
  }

  function showToast(msg, isError) {
    const el = document.getElementById('room-toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'room-toast show' + (isError ? ' error' : '');
    if (roomUI.toastTimer) clearTimeout(roomUI.toastTimer);
    roomUI.toastTimer = setTimeout(() => {
      el.className = 'room-toast';
    }, 2800);
  }

  async function apiRequest(url, method, body) {
    const res = await fetch(url, {
      method: method || 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  function closeStream() {
    if (roomUI.eventSource) {
      roomUI.eventSource.close();
      roomUI.eventSource = null;
    }
  }

  function connectStream(code, playerId) {
    closeStream();
    const url = `/api/rooms/${encodeURIComponent(code)}/events?playerId=${encodeURIComponent(playerId)}`;
    const es = new EventSource(url);
    roomUI.eventSource = es;

    es.addEventListener('state', (evt) => {
      try {
        const nextState = JSON.parse(evt.data);
        const prevPhase = roomUI.room ? roomUI.room.phase : null;
        const prevPot = roomUI.room ? roomUI.room.pot : 0;
        roomUI.room = nextState;

        // Subtle sound cues on state transitions
        if (prevPhase && Sound) {
          if (nextState.phase === 'round_over' && prevPhase !== 'round_over') {
            const won = nextState.lastWinners.some(w => w.id === roomUI.playerId);
            if (won) Sound.win(); else Sound.chip();
          } else if (nextState.phase === 'compare_pending' && prevPhase !== 'compare_pending') {
            Sound.compare();
          } else if (nextState.pot > prevPot) {
            Sound.chip();
          }
        }

        if (nextState.phase !== 'playing') {
          roomUI.choosingCompare = false;
        }
        if (nextState.phase !== 'settle_pending') {
          roomUI.settleSelectedIds.clear();
        }

        renderRoomView();
      } catch (_) {}
    });

    es.onerror = () => {
      const statusDot = document.getElementById('room-conn-status');
      if (statusDot) {
        statusDot.textContent = '重连中…';
        statusDot.className = 'conn-badge offline';
      }
    };

    es.onopen = () => {
      const statusDot = document.getElementById('room-conn-status');
      if (statusDot) {
        statusDot.textContent = '实时同步中';
        statusDot.className = 'conn-badge online';
      }
    };
  }

  async function enterRoom(code, playerId, state) {
    roomUI.code = code;
    roomUI.playerId = playerId;
    roomUI.room = state;
    roomUI.choosingCompare = false;
    roomUI.settleSelectedIds.clear();
    saveSession(code, playerId);
    updateUrlRoomParam(code);
    connectStream(code, playerId);
    renderRoomView();
  }

  function leaveRoom() {
    closeStream();
    roomUI.code = null;
    roomUI.playerId = null;
    roomUI.room = null;
    roomUI.choosingCompare = false;
    clearSession();
    updateUrlRoomParam(null);
    renderRoomView();
  }

  function updateUrlRoomParam(code) {
    try {
      const url = new URL(window.location.href);
      if (code) url.searchParams.set('room', code);
      else url.searchParams.delete('room');
      window.history.replaceState({}, '', url.toString());
    } catch (_) {}
  }

  async function sendAction(action, extra) {
    if (!roomUI.code || !roomUI.playerId) return;
    try {
      const res = await apiRequest(`/api/rooms/${encodeURIComponent(roomUI.code)}/action`, 'POST', {
        playerId: roomUI.playerId,
        action,
        ...(extra || {})
      });
      if (res.state) {
        roomUI.room = res.state;
        renderRoomView();
      }
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function isLocalHostName(hostname) {
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '0.0.0.0';
  }

  function getInviteUrl() {
    if (roomUI.serverInfo && roomUI.serverInfo.publicUrl) {
      try {
        const pub = new URL(roomUI.serverInfo.publicUrl);
        pub.searchParams.set('room', roomUI.code);
        return pub.toString();
      } catch (_) {}
    }

    const url = new URL(window.location.href);
    if (isLocalHostName(url.hostname) && roomUI.serverInfo && roomUI.serverInfo.primaryLanIp) {
      url.hostname = roomUI.serverInfo.primaryLanIp;
    }
    url.searchParams.set('room', roomUI.code);
    return url.toString();
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg || '已复制到剪贴板！');
    } catch (_) {
      // Fallback for non-HTTPS LAN IPs
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        showToast(successMsg || '已复制到剪贴板！');
      } catch (e) {
        showToast('请手动复制内容', true);
      }
      document.body.removeChild(ta);
    }
  }

  // ===================== RENDERING =====================
  function renderRoomView() {
    const lobbyEl = document.getElementById('room-lobby-screen');
    const activeEl = document.getElementById('room-active-screen');
    if (!lobbyEl || !activeEl) return;

    if (!roomUI.room) {
      lobbyEl.classList.remove('hidden');
      activeEl.classList.add('hidden');
      renderLobbyExtras();
      return;
    }

    lobbyEl.classList.add('hidden');
    activeEl.classList.remove('hidden');
    renderActiveRoom();
  }

  function renderLobbyExtras() {
    const warnEl = document.getElementById('room-offline-warn');
    if (warnEl) {
      warnEl.classList.toggle('hidden', !isFileProtocol());
    }

    const saved = loadSavedSession();
    const resumeBar = document.getElementById('room-resume-bar');
    if (resumeBar) {
      if (saved && saved.code && !isFileProtocol()) {
        resumeBar.classList.remove('hidden');
        resumeBar.innerHTML = `
          <span>检测到上次房间记录：<strong>${saved.code}</strong></span>
          <button class="btn btn-sm btn-gold" id="btn-resume-room">🔄 尝试回到房间 ${saved.code}</button>
        `;
        document.getElementById('btn-resume-room').onclick = async () => {
          try {
            const data = await apiRequest(`/api/rooms/${encodeURIComponent(saved.code)}/join`, 'POST', {
              playerId: saved.playerId,
              name: loadSavedName() || '玩家'
            });
            enterRoom(data.roomCode, data.playerId, data.state);
            showToast(`已重新连回房间 ${data.roomCode}`);
          } catch (err) {
            clearSession();
            renderLobbyExtras();
            showToast(err.message, true);
          }
        };
      } else {
        resumeBar.classList.add('hidden');
      }
    }
  }

  function renderActiveRoom() {
    const r = roomUI.room;
    const me = r.players.find(p => p.id === roomUI.playerId);
    const isHost = r.hostId === roomUI.playerId;

    // Header info
    document.getElementById('rm-code').textContent = r.code;
    document.getElementById('rm-seat-count').textContent = `${r.players.length}/${r.config.maxPlayers} 人`;
    document.getElementById('rm-hand-no').textContent = r.handNumber > 0 ? `第 ${r.handNumber} 局` : '等待开局';

    const inviteInput = document.getElementById('rm-invite-url');
    if (inviteInput) inviteInput.value = getInviteUrl();

    const inviteHint = document.getElementById('rm-invite-hint');
    if (inviteHint) {
      const usingLocal = isLocalHostName(window.location.hostname) && !(roomUI.serverInfo && roomUI.serverInfo.publicUrl);
      if (usingLocal) {
        inviteHint.classList.remove('hidden');
        const lan = roomUI.serverInfo && roomUI.serverInfo.primaryLanIp;
        inviteHint.textContent = lan
          ? `💡 已自动将 127.0.0.1 替换为本机局域网地址 (${lan})，请让朋友手机连接同一 Wi-Fi 打开；若校园网/异地无法互访，请部署公网 HTTPS 后分享。`
          : `⚠️ 当前为 127.0.0.1 本机地址，其他手机无法访问，请使用局域网 IP 或部署到公网后分享。`;
      } else {
        inviteHint.classList.add('hidden');
      }
    }

    // Settings drawer visibility (host only)
    const settingsBtn = document.getElementById('btn-rm-settings');
    if (settingsBtn) settingsBtn.classList.toggle('hidden', !isHost);
    const settingsPanel = document.getElementById('rm-settings-panel');
    if (settingsPanel) {
      settingsPanel.classList.toggle('hidden', !isHost || !roomUI.showSettings);
      if (isHost && roomUI.showSettings) {
        renderHostSettings(r);
      }
    }

    // Center Pot & Turn HUD
    document.getElementById('rm-pot-val').textContent = r.pot.toLocaleString();
    document.getElementById('rm-round-chip').textContent =
      r.phase === 'lobby'
        ? (r.config.maxRounds === 0 ? '等待开局（无封顶）' : `等待开局（${r.config.maxRounds} 轮封顶）`)
        : (r.config.maxRounds === 0
            ? `第 ${r.roundNumber} 轮（无封顶）`
            : `第 ${Math.min(r.roundNumber, r.config.maxRounds)} / ${r.config.maxRounds} 轮`);
    document.getElementById('rm-stake-chip').textContent =
      `单注 ${r.currentStake.toLocaleString()}（看牌 ${(r.currentStake * 2).toLocaleString()}）`;

    const turnBanner = document.getElementById('rm-turn-banner');
    if (r.phase === 'lobby') {
      turnBanner.className = 'rm-turn-banner neutral';
      turnBanner.textContent = '📢 邀请朋友点链接或输入房间号加入，线下备好实体扑克牌即可开局！';
    } else if (r.phase === 'playing') {
      const cur = r.players[r.turnIndex];
      const isMyTurn = cur && cur.id === roomUI.playerId;
      turnBanner.className = 'rm-turn-banner ' + (isMyTurn ? 'my-turn' : 'active');
      turnBanner.textContent = isMyTurn
        ? `🔥 轮到你行动了！（${me && me.hasSeen ? '已看牌 · 2倍注' : '闷牌中 · 1倍注'}）`
        : `⏳ 当前轮到「${cur ? cur.name : ''}」行动…`;
    } else if (r.phase === 'compare_pending' && r.pendingCompare) {
      const initP = r.players.find(p => p.id === r.pendingCompare.initiatorId);
      const tgtP = r.players.find(p => p.id === r.pendingCompare.targetId);
      turnBanner.className = 'rm-turn-banner compare';
      turnBanner.textContent = `⚔️ 「${initP ? initP.name : ''}」发起与「${tgtP ? tgtP.name : ''}」比牌！请线下亮牌后在下方确认胜者`;
    } else if (r.phase === 'settle_pending') {
      turnBanner.className = 'rm-turn-banner settle';
      turnBanner.textContent = `🏁 全体亮牌结算！请线下比大小，并在下方点选本局赢家发放底池 ${r.pot}`;
    } else if (r.phase === 'round_over') {
      const winText = r.lastWinners.map(w => `${w.name} (+${w.amount})`).join('、');
      turnBanner.className = 'rm-turn-banner win';
      turnBanner.textContent = `🏆 本局结束！赢家：${winText}`;
    }

    // Render Seats Grid (2..6 players)
    renderRoomSeats(r, isHost);

    // Render Contextual Action Deck
    renderRoomActionDeck(r, me, isHost);

    // Render Logs
    const logList = document.getElementById('rm-log-list');
    logList.innerHTML = r.logs.map(item =>
      `<li class="log-item log-${item.type}"><span class="log-time">${item.time}</span> ${escapeHtml(item.text)}</li>`
    ).join('');
  }

  function renderHostSettings(r) {
    const panel = document.getElementById('rm-settings-panel');
    const locked = r.phase === 'playing' || r.phase === 'compare_pending' || r.phase === 'settle_pending';
    panel.innerHTML = `
      <div class="host-cfg-grid">
        <label>底注
          <select id="cfg-ante" ${locked ? 'disabled' : ''}>
            ${[5, 10, 20, 50, 100].map(v => `<option value="${v}" ${r.config.ante === v ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </label>
        <label>新玩家初始筹码
          <select id="cfg-chips" ${locked ? 'disabled' : ''}>
            ${[500, 1000, 2000, 5000, 10000].map(v => `<option value="${v}" ${r.config.startingChips === v ? 'selected' : ''}>${v.toLocaleString()}</option>`).join('')}
          </select>
        </label>
        <label>封顶轮数
          <select id="cfg-rounds" ${locked ? 'disabled' : ''}>
            ${[0, 6, 8, 10, 15, 20].map(v => `<option value="${v}" ${r.config.maxRounds === v ? 'selected' : ''}>${v === 0 ? '无封顶（不限轮数）' : `${v} 轮`}</option>`).join('')}
          </select>
        </label>
        <label class="cfg-check">
          <input type="checkbox" id="cfg-r1-compare" ${r.config.allowFirstRoundCompare ? 'checked' : ''} ${locked ? 'disabled' : ''} />
          <span>第1轮即可比牌</span>
        </label>
        <button class="btn btn-sm btn-gold" id="btn-save-cfg" ${locked ? 'disabled' : ''}>保存规则</button>
      </div>
      ${locked ? '<p class="cfg-lock-tip">牌局进行中暂不可改规则，本局结算后即可修改。</p>' : ''}
    `;

    const saveBtn = document.getElementById('btn-save-cfg');
    if (saveBtn && !locked) {
      saveBtn.onclick = () => {
        sendAction('update_config', {
          config: {
            ante: Number(document.getElementById('cfg-ante').value),
            startingChips: Number(document.getElementById('cfg-chips').value),
            maxRounds: Number(document.getElementById('cfg-rounds').value),
            allowFirstRoundCompare: document.getElementById('cfg-r1-compare').checked
          }
        });
        roomUI.showSettings = false;
      };
    }
  }

  function renderRoomSeats(r, isHost) {
    const grid = document.getElementById('rm-seats-grid');
    const isPlaying = r.phase === 'playing';
    const canManageSeats = r.phase === 'lobby' || r.phase === 'round_over';
    const winnerSet = new Set(r.lastWinners.map(w => w.id));

    grid.innerHTML = r.players.map((p, idx) => {
      const isMe = p.id === roomUI.playerId;
      const isTurn = isPlaying && r.turnIndex === idx;
      const isDealer = r.dealerIndex === idx && r.phase !== 'lobby';
      const isWinner = r.phase === 'round_over' && winnerSet.has(p.id);
      const isCompareTarget = roomUI.choosingCompare && !isMe && !p.folded && !p.outOfHand;
      const inCompare = r.phase === 'compare_pending' && r.pendingCompare &&
        (r.pendingCompare.initiatorId === p.id || r.pendingCompare.targetId === p.id);

      let statusPill = '<span class="rm-status-pill idle">等待中</span>';
      if (r.phase !== 'lobby') {
        if (p.outOfHand) statusPill = '<span class="rm-status-pill fold">旁观</span>';
        else if (p.folded) statusPill = '<span class="rm-status-pill fold">已弃牌/出局</span>';
        else if (p.hasSeen) statusPill = '<span class="rm-status-pill seen">👀 已看牌 (2x)</span>';
        else statusPill = '<span class="rm-status-pill blind">🃏 闷牌中 (1x)</span>';
      }

      const profitClass = p.netProfit > 0 ? 'pos' : p.netProfit < 0 ? 'neg' : '';
      const profitText = (p.netProfit >= 0 ? '+' : '') + p.netProfit.toLocaleString();

      const hostMiniBar = isHost ? `
        <div class="seat-host-tools">
          ${canManageSeats && idx > 0 ? `<button class="mini-tool" data-move="${p.id}" data-dir="up" title="前移座位">←</button>` : ''}
          ${canManageSeats && idx < r.players.length - 1 ? `<button class="mini-tool" data-move="${p.id}" data-dir="down" title="后移座位">→</button>` : ''}
          <button class="mini-tool gold" data-rebuy="${p.id}" title="给该玩家补码">+补码</button>
          ${canManageSeats && p.id !== r.hostId ? `<button class="mini-tool danger" data-kick="${p.id}" title="移出房间">✕</button>` : ''}
        </div>
      ` : '';

      const proxyFoldBtn = isHost && isTurn && !isMe ? `
        <button class="btn btn-xs btn-danger-outline seat-proxy-btn" data-proxy-fold="${p.id}">代弃牌</button>
      ` : '';

      return `
        <div class="rm-seat-card ${isMe ? 'is-me' : ''} ${isTurn ? 'is-turn' : ''} ${p.folded ? 'is-folded' : ''} ${isWinner ? 'is-winner' : ''} ${inCompare ? 'in-compare' : ''} ${isCompareTarget ? 'compare-target' : ''}"
             data-seat-pid="${p.id}">
          ${p.lastAction ? `<div class="action-bubble ${p.lastActionType}">${escapeHtml(p.lastAction)}</div>` : ''}
          ${isCompareTarget ? '<div class="compare-click-tag">点击与 TA 比牌</div>' : ''}

          <div class="rm-seat-top">
            <div class="rm-seat-ident">
              <span class="seat-num">${idx + 1}</span>
              <span class="online-dot ${p.connected ? 'on' : 'off'}" title="${p.connected ? '在线' : '离线'}"></span>
              <strong class="rm-seat-name">${escapeHtml(p.name)}</strong>
              ${isMe ? '<span class="me-tag">我</span>' : ''}
              ${p.id === r.hostId ? '<span class="host-tag">房主</span>' : ''}
              ${isDealer ? '<span class="dealer-inline">庄</span>' : ''}
            </div>
            ${proxyFoldBtn}
          </div>

          <div class="rm-seat-chips">
            <div class="rm-chip-main">🪙 <strong>${p.chips.toLocaleString()}</strong></div>
            <div class="rm-chip-sub">
              ${p.totalBet > 0 ? `<span>本局 ${p.totalBet.toLocaleString()}</span>` : ''}
              <span class="profit-chip ${profitClass}">盈亏 ${profitText}</span>
            </div>
          </div>

          <div class="rm-seat-bottom">
            ${statusPill}
            ${hostMiniBar}
          </div>
        </div>
      `;
    }).join('');

    // Bind compare target click
    if (roomUI.choosingCompare) {
      grid.querySelectorAll('.compare-target').forEach(card => {
        card.onclick = () => {
          const targetId = card.getAttribute('data-seat-pid');
          roomUI.choosingCompare = false;
          sendAction('compare', { targetId });
        };
      });
    }

    // Bind host tools
    grid.querySelectorAll('[data-move]').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        sendAction('move_seat', {
          targetId: btn.getAttribute('data-move'),
          direction: btn.getAttribute('data-dir')
        });
      };
    });

    grid.querySelectorAll('[data-rebuy]').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        openRebuyModal(btn.getAttribute('data-rebuy'));
      };
    });

    grid.querySelectorAll('[data-kick]').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const tid = btn.getAttribute('data-kick');
        const target = r.players.find(x => x.id === tid);
        if (window.confirm(`确定将「${target ? target.name : ''}」移出房间吗？`)) {
          sendAction('kick_player', { targetId: tid });
        }
      };
    });

    grid.querySelectorAll('[data-proxy-fold]').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        sendAction('fold', { proxyPlayerId: btn.getAttribute('data-proxy-fold') });
      };
    });
  }

  function renderRoomActionDeck(r, me, isHost) {
    const deck = document.getElementById('rm-action-deck');
    if (!me) {
      deck.innerHTML = `<div class="waiting-note">你当前不在座位中。</div>`;
      return;
    }

    // 1. Lobby or Round Over
    if (r.phase === 'lobby' || r.phase === 'round_over') {
      const canStart = r.phase === 'round_over' || isHost;
      const eligibleCount = r.players.filter(p => p.chips >= r.config.ante).length;
      deck.innerHTML = `
        <div class="action-group center">
          ${canStart
            ? `<button class="btn btn-gold btn-lg" id="rm-btn-start" ${eligibleCount < 2 ? 'disabled' : ''}>
                 🃏 ${r.phase === 'lobby' ? '线下发真牌 · 开始第 1 局' : `线下发真牌 · 开始第 ${r.handNumber + 1} 局`}（收底注 ${r.config.ante}）
               </button>`
            : `<span class="waiting-note">等待房主点击开始第 1 局…（已就座 ${r.players.length} 人）</span>`
          }
          <button class="btn btn-ghost" id="rm-btn-self-rebuy">🪙 补码（最高100万）</button>
          ${isHost && r.canUndo ? `<button class="btn btn-ghost" id="rm-btn-undo">↩️ 撤销上一步</button>` : ''}
        </div>
        ${eligibleCount < 2 ? `<p class="deck-sub-tip">至少需要 2 位筹码 ≥ ${r.config.ante} 的玩家才能开局，可通过「补码」补充筹码。</p>` : ''}
      `;
      const startBtn = document.getElementById('rm-btn-start');
      if (startBtn) startBtn.onclick = () => sendAction('start_hand');
      document.getElementById('rm-btn-self-rebuy').onclick = () => {
        openRebuyModal(me.id);
      };
      const undoBtn = document.getElementById('rm-btn-undo');
      if (undoBtn) undoBtn.onclick = () => sendAction('undo');
      return;
    }

    // 2. Compare Pending (Physical cards comparison resolution!)
    if (r.phase === 'compare_pending' && r.pendingCompare) {
      const initP = r.players.find(p => p.id === r.pendingCompare.initiatorId);
      const tgtP = r.players.find(p => p.id === r.pendingCompare.targetId);
      const canResolve = isHost || me.id === r.pendingCompare.initiatorId || me.id === r.pendingCompare.targetId;

      if (!canResolve) {
        deck.innerHTML = `
          <div class="waiting-note">
            ⚔️ 正在等待 <strong>${escapeHtml(initP.name)}</strong> 与 <strong>${escapeHtml(tgtP.name)}</strong> 线下比牌并确认结果…
          </div>
        `;
        return;
      }

      deck.innerHTML = `
        <div class="resolve-box">
          <div class="resolve-title">⚔️ 线下比牌裁定（经典规则：同牌型同点数，主动发起方「${escapeHtml(initP.name)}」判负）</div>
          <div class="action-group center">
            <button class="btn btn-primary btn-lg" id="rm-cmp-init-win">✅ ${escapeHtml(initP.name)} 胜出</button>
            <button class="btn btn-gold btn-lg" id="rm-cmp-tgt-win">✅ ${escapeHtml(tgtP.name)} 胜出</button>
            <button class="btn btn-ghost" id="rm-cmp-cancel">↩️ 误点取消</button>
          </div>
          <label class="resolve-check">
            <input type="checkbox" id="rm-cmp-235" ${roomUI.compareSpecial235 ? 'checked' : ''} />
            <span>本次触发了「235 吃豹子」（仅记录到战报）</span>
          </label>
        </div>
      `;

      const cb = document.getElementById('rm-cmp-235');
      cb.onchange = () => { roomUI.compareSpecial235 = cb.checked; };

      document.getElementById('rm-cmp-init-win').onclick = () => {
        const sp = roomUI.compareSpecial235;
        roomUI.compareSpecial235 = false;
        sendAction('resolve_compare', { winnerId: initP.id, special235: sp });
      };
      document.getElementById('rm-cmp-tgt-win').onclick = () => {
        const sp = roomUI.compareSpecial235;
        roomUI.compareSpecial235 = false;
        sendAction('resolve_compare', { winnerId: tgtP.id, special235: sp });
      };
      document.getElementById('rm-cmp-cancel').onclick = () => {
        roomUI.compareSpecial235 = false;
        sendAction('cancel_compare');
      };
      return;
    }

    // 3. Settle Pending (Multi-way showdown winner selection)
    if (r.phase === 'settle_pending') {
      const active = r.players.filter(p => !p.folded && !p.outOfHand);
      const canSettle = isHost || active.some(p => p.id === me.id);

      if (!canSettle) {
        deck.innerHTML = `<div class="waiting-note">🏁 正在等待在局玩家或房主确认本局亮牌赢家…</div>`;
        return;
      }

      deck.innerHTML = `
        <div class="resolve-box">
          <div class="resolve-title">🏁 请线下亮牌比大小，点击选择本局赢家（支持多选平分底池 ${r.pot}）：</div>
          <div class="settle-pick-row">
            ${active.map(p => {
              const picked = roomUI.settleSelectedIds.has(p.id);
              return `<button class="btn ${picked ? 'btn-gold' : 'btn-ghost'}" data-settle-id="${p.id}">
                ${picked ? '🏆 ' : ''}${escapeHtml(p.name)}
              </button>`;
            }).join('')}
          </div>
          <div class="action-group center">
            <button class="btn btn-primary btn-lg" id="rm-btn-confirm-settle" ${roomUI.settleSelectedIds.size === 0 ? 'disabled' : ''}>
              💰 确认发放底池 (${r.pot})
            </button>
            ${isHost && r.canUndo ? `<button class="btn btn-ghost" id="rm-btn-undo">↩️ 返回上一状态</button>` : ''}
          </div>
        </div>
      `;

      deck.querySelectorAll('[data-settle-id]').forEach(btn => {
        btn.onclick = () => {
          const id = btn.getAttribute('data-settle-id');
          if (roomUI.settleSelectedIds.has(id)) roomUI.settleSelectedIds.delete(id);
          else roomUI.settleSelectedIds.add(id);
          renderRoomActionDeck(r, me, isHost);
        };
      });

      document.getElementById('rm-btn-confirm-settle').onclick = () => {
        sendAction('confirm_settle', { winnerIds: Array.from(roomUI.settleSelectedIds) });
      };
      const undoBtn = document.getElementById('rm-btn-undo');
      if (undoBtn) undoBtn.onclick = () => sendAction('undo');
      return;
    }

    // 4. Playing phase
    const curPlayer = r.players[r.turnIndex];
    const isMyTurn = curPlayer && curPlayer.id === me.id;
    const activeOpponents = r.players.filter(p => !p.folded && !p.outOfHand && p.id !== me.id);
    const minCompareRound = r.config.allowFirstRoundCompare ? 1 : 2;
    const canCompare = r.roundNumber >= minCompareRound && activeOpponents.length > 0;

    let mainControlsHTML = '';

    if (me.folded || me.outOfHand) {
      mainControlsHTML = `<div class="waiting-note">你本局已${me.outOfHand ? '旁观' : '弃牌'}，等待本局结算…</div>`;
    } else if (!isMyTurn) {
      mainControlsHTML = `
        <div class="action-group center">
          ${!me.hasSeen ? `<button class="btn btn-info" id="rm-btn-peek">👀 我看牌了（提前声明）</button>` : '<span class="seen-tag">已看牌 (2倍注)</span>'}
          <span class="waiting-note">等待 <strong>${escapeHtml(curPlayer ? curPlayer.name : '')}</strong> 行动…</span>
        </div>
      `;
    } else if (roomUI.choosingCompare) {
      const cmpCost = Math.min(me.chips, r.currentStake * 2);
      mainControlsHTML = `
        <div class="action-group center">
          <span class="compare-prompt">选择要比牌的对手（费用 ${cmpCost}）：</span>
          ${activeOpponents.map(o => `<button class="btn btn-compare" data-cmp-tgt="${o.id}">⚔️ ${escapeHtml(o.name)}</button>`).join('')}
          <button class="btn btn-ghost" id="rm-btn-cancel-cmp">取消</button>
        </div>
      `;
    } else {
      const callCost = me.hasSeen ? r.currentStake * 2 : r.currentStake;
      const actualCall = Math.min(me.chips, callCost);
      const isAllIn = me.chips <= callCost;
      const cmpCost = Math.min(me.chips, r.currentStake * 2);
      const raiseTiers = r.config.stakeTiers.filter(t => {
        if (t <= r.currentStake) return false;
        const cost = me.hasSeen ? t * 2 : t;
        return me.chips >= cost;
      });

      mainControlsHTML = `
        <div class="action-group center">
          ${!me.hasSeen
            ? `<button class="btn btn-info" id="rm-btn-peek">👀 我看牌了</button>`
            : `<span class="seen-tag">已看牌 (2x)</span>`
          }
          <button class="btn btn-primary btn-lg" id="rm-btn-call">
            🪙 ${isAllIn ? '全下开牌' : (me.hasSeen ? '跟注' : '闷跟')} ${actualCall}
          </button>
          ${raiseTiers.map(tier => {
            const cost = me.hasSeen ? tier * 2 : tier;
            return `<button class="btn btn-gold" data-rm-raise="${tier}">⬆️ ${me.hasSeen ? '加注' : '闷加'} ${cost}</button>`;
          }).join('')}
          <button class="btn btn-compare" id="rm-btn-compare" ${canCompare ? '' : `disabled title="第 ${minCompareRound} 轮起可发起比牌"`}>
            ⚔️ 比牌 ${cmpCost}${canCompare ? '' : ` (第${minCompareRound}轮起)`}
          </button>
          <button class="btn btn-danger" id="rm-btn-fold">🏳️ 弃牌</button>
        </div>
      `;
    }

    const hostPlayStrip = isHost ? `
      <div class="host-play-strip">
        <span>房主工具：</span>
        <button class="btn btn-xs btn-ghost" id="rm-btn-force-settle">🏁 提前全体亮牌结算</button>
        ${r.canUndo ? `<button class="btn btn-xs btn-ghost" id="rm-btn-undo">↩️ 撤销上一步</button>` : ''}
      </div>
    ` : '';

    deck.innerHTML = mainControlsHTML + hostPlayStrip;

    // Bind playing controls
    const peekBtn = document.getElementById('rm-btn-peek');
    if (peekBtn) peekBtn.onclick = () => sendAction('peek');

    const callBtn = document.getElementById('rm-btn-call');
    if (callBtn) callBtn.onclick = () => sendAction('call');

    const foldBtn = document.getElementById('rm-btn-fold');
    if (foldBtn) foldBtn.onclick = () => sendAction('fold');

    deck.querySelectorAll('[data-rm-raise]').forEach(btn => {
      btn.onclick = () => sendAction('raise', { tier: Number(btn.getAttribute('data-rm-raise')) });
    });

    const cmpBtn = document.getElementById('rm-btn-compare');
    if (cmpBtn && canCompare) {
      cmpBtn.onclick = () => {
        if (activeOpponents.length === 1) {
          sendAction('compare', { targetId: activeOpponents[0].id });
        } else {
          roomUI.choosingCompare = true;
          renderRoomView();
        }
      };
    }

    deck.querySelectorAll('[data-cmp-tgt]').forEach(btn => {
      btn.onclick = () => {
        roomUI.choosingCompare = false;
        sendAction('compare', { targetId: btn.getAttribute('data-cmp-tgt') });
      };
    });

    const cancelCmp = document.getElementById('rm-btn-cancel-cmp');
    if (cancelCmp) cancelCmp.onclick = () => {
      roomUI.choosingCompare = false;
      renderRoomView();
    };

    const forceSettle = document.getElementById('rm-btn-force-settle');
    if (forceSettle) forceSettle.onclick = () => {
      if (window.confirm('确定提前结束下注，进入全体亮牌结算吗？')) {
        sendAction('trigger_settle');
      }
    };

    const undoBtn = document.getElementById('rm-btn-undo');
    if (undoBtn) undoBtn.onclick = () => sendAction('undo');
  }

  function openRebuyModal(defaultTargetId) {
    if (!roomUI.room) return;
    const r = roomUI.room;
    const isHost = r.hostId === roomUI.playerId;
    const select = document.getElementById('rebuy-target-select');
    const wrap = document.getElementById('rebuy-target-wrap');
    const input = document.getElementById('rebuy-amount-input');

    const options = isHost
      ? r.players
      : r.players.filter(p => p.id === roomUI.playerId);

    select.innerHTML = options.map(p =>
      `<option value="${p.id}" ${(defaultTargetId || roomUI.playerId) === p.id ? 'selected' : ''}>${escapeHtml(p.name)}（当前 ${p.chips.toLocaleString()}）</option>`
    ).join('');
    wrap.classList.toggle('hidden', !isHost && options.length <= 1);
    input.value = String(Math.min(1000000, Math.max(10, r.config.startingChips)));

    document.getElementById('rebuy-modal').classList.remove('hidden');
  }

  function openLedgerModal() {
    if (!roomUI.room) return;
    const r = roomUI.room;
    const sorted = r.players.slice().sort((a, b) => b.netProfit - a.netProfit);
    const body = document.getElementById('ledger-table-body');
    body.innerHTML = sorted.map((p, idx) => {
      const cls = p.netProfit > 0 ? 'pos' : p.netProfit < 0 ? 'neg' : '';
      const pf = (p.netProfit >= 0 ? '+' : '') + p.netProfit.toLocaleString();
      return `
        <tr>
          <td>#${idx + 1}</td>
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td>${p.totalBuyIn.toLocaleString()}</td>
          <td><strong>${p.chips.toLocaleString()}</strong></td>
          <td class="stat-val ${cls}"><strong>${pf}</strong></td>
          <td>${p.handsWon} 胜</td>
        </tr>
      `;
    }).join('');

    document.getElementById('btn-copy-ledger').onclick = () => {
      const lines = [
        `♠️ Enoch 扎金花实牌房账单（房间 ${r.code} · 共 ${r.handNumber} 局）`,
        '------------------------',
        ...sorted.map((p, i) => {
          const pf = (p.netProfit >= 0 ? '+' : '') + p.netProfit.toLocaleString();
          return `${i + 1}. ${p.name}：净盈亏 ${pf}（当前 ${p.chips.toLocaleString()} / 总买入 ${p.totalBuyIn.toLocaleString()}）`;
        })
      ];
      copyText(lines.join('\n'), '账单已复制，可直接发到微信群！');
    };

    document.getElementById('ledger-modal').classList.remove('hidden');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ===================== BIND EVENTS =====================
  function initRoomModule() {
    if (!isFileProtocol()) {
      apiRequest('/api/server-info', 'GET')
        .then(info => {
          roomUI.serverInfo = info;
          if (roomUI.room) renderActiveRoom();
        })
        .catch(() => {});
    }

    const savedName = loadSavedName();
    const createNameEl = document.getElementById('rm-create-name');
    const joinNameEl = document.getElementById('rm-join-name');
    const joinCodeEl = document.getElementById('rm-join-code');

    if (createNameEl && savedName) createNameEl.value = savedName;
    if (joinNameEl && savedName) joinNameEl.value = savedName;

    // Check URL ?room=XXXX deep link
    const params = new URLSearchParams(window.location.search);
    const urlRoom = (params.get('room') || '').trim().toUpperCase();
    if (urlRoom && joinCodeEl) {
      joinCodeEl.value = urlRoom;
      // If we already have a saved session for THIS exact room, auto-rejoin!
      const saved = loadSavedSession();
      if (saved && saved.code === urlRoom && !isFileProtocol()) {
        apiRequest(`/api/rooms/${encodeURIComponent(urlRoom)}/join`, 'POST', {
          playerId: saved.playerId,
          name: savedName || '玩家'
        }).then(data => {
          enterRoom(data.roomCode, data.playerId, data.state);
        }).catch(() => {});
      }
    }

    // Create room form
    document.getElementById('rm-create-form').onsubmit = async (e) => {
      e.preventDefault();
      if (isFileProtocol()) {
        return showToast('请先运行 node server.js 或通过公网网址打开后再创建多人房间', true);
      }
      const name = createNameEl.value.trim();
      if (!name) return showToast('请先输入你的昵称', true);
      saveName(name);
      if (joinNameEl) joinNameEl.value = name;

      try {
        const data = await apiRequest('/api/rooms', 'POST', {
          name,
          config: {
            maxPlayers: Number(document.getElementById('rm-create-max').value),
            startingChips: Number(document.getElementById('rm-create-chips').value),
            ante: Number(document.getElementById('rm-create-ante').value),
            maxRounds: Number(document.getElementById('rm-create-rounds').value),
            allowFirstRoundCompare: document.getElementById('rm-create-r1cmp').checked
          }
        });
        enterRoom(data.roomCode, data.playerId, data.state);
        showToast(`房间 ${data.roomCode} 创建成功！快发链接拉朋友吧`);
      } catch (err) {
        showToast(err.message, true);
      }
    };

    // Join room form
    document.getElementById('rm-join-form').onsubmit = async (e) => {
      e.preventDefault();
      if (isFileProtocol()) {
        return showToast('请先运行 node server.js 或通过公网网址打开后再加入多人房间', true);
      }
      const code = joinCodeEl.value.trim().toUpperCase();
      const name = joinNameEl.value.trim();
      if (!code) return showToast('请输入 4 位房间号', true);
      if (!name) return showToast('请输入你的昵称', true);
      saveName(name);
      if (createNameEl) createNameEl.value = name;

      const saved = loadSavedSession();
      const reuseId = saved && saved.code === code ? saved.playerId : undefined;

      try {
        const data = await apiRequest(`/api/rooms/${encodeURIComponent(code)}/join`, 'POST', {
          name,
          playerId: reuseId
        });
        enterRoom(data.roomCode, data.playerId, data.state);
        showToast(data.reconnected ? `已重连回房间 ${data.roomCode}` : `成功加入房间 ${data.roomCode}！`);
      } catch (err) {
        showToast(err.message, true);
      }
    };

    // Room header buttons
    document.getElementById('btn-copy-invite').onclick = () => {
      if (!roomUI.code) return;
      const text = `来打 Enoch 扎金花啦！我们自带扑克牌，手机同步记筹码 🃏\n房间号：${roomUI.code}\n点击直接加入：${getInviteUrl()}`;
      copyText(text, '邀请文案与链接已复制，发给微信好友即可加入！');
    };

    document.getElementById('btn-copy-link-only').onclick = () => {
      if (!roomUI.code) return;
      copyText(getInviteUrl(), '邀请链接已复制！');
    };

    document.getElementById('btn-rm-rebuy-open').onclick = () => openRebuyModal(roomUI.playerId);

    document.getElementById('btn-rm-settings').onclick = () => {
      roomUI.showSettings = !roomUI.showSettings;
      renderActiveRoom();
    };

    document.getElementById('btn-rm-ledger').onclick = openLedgerModal;

    document.getElementById('btn-rm-leave').onclick = () => {
      if (window.confirm('确定离开当前房间吗？（记住房间号随时可以再回来）')) {
        leaveRoom();
      }
    };

    // Rebuy modal events
    const rebuyModal = document.getElementById('rebuy-modal');
    document.getElementById('btn-close-rebuy').onclick = () => rebuyModal.classList.add('hidden');
    rebuyModal.onclick = (e) => { if (e.target === rebuyModal) rebuyModal.classList.add('hidden'); };
    document.querySelectorAll('[data-rebuy-amt]').forEach(btn => {
      btn.onclick = () => {
        document.getElementById('rebuy-amount-input').value = btn.getAttribute('data-rebuy-amt');
      };
    });
    document.getElementById('rebuy-form').onsubmit = async (e) => {
      e.preventDefault();
      const targetId = document.getElementById('rebuy-target-select').value || roomUI.playerId;
      const amt = Math.floor(Number(document.getElementById('rebuy-amount-input').value));
      if (!Number.isFinite(amt) || amt < 10 || amt > 1000000) {
        return showToast('单次补码金额需在 10 ~ 1,000,000 之间', true);
      }
      await sendAction('rebuy', { targetId, amount: amt });
      rebuyModal.classList.add('hidden');
      showToast(`已成功补码 +${amt.toLocaleString()}！`);
    };

    // Ledger modal close
    const ledgerModal = document.getElementById('ledger-modal');
    document.getElementById('btn-close-ledger').onclick = () => ledgerModal.classList.add('hidden');
    ledgerModal.onclick = (e) => { if (e.target === ledgerModal) ledgerModal.classList.add('hidden'); };

    renderRoomView();
  }

  global.ZhajinhuaRoom = {
    init: initRoomModule
  };
})(window);
