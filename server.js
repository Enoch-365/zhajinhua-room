'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8765;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_ROOT = path.resolve(__dirname);
const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours inactivity cleanup

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

// ===================== IN-MEMORY ROOM STORE =====================
// Map<roomCode, Room>
const rooms = new Map();

function randomRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // avoid O/0/I/1 confusion
  for (let tries = 0; tries < 50; tries++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function randomId() {
  return crypto.randomBytes(8).toString('hex');
}

function nowTimeStr() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildStakeTiers(ante) {
  return [ante, ante * 2, ante * 5, ante * 10];
}

function createRoomState(hostName, config) {
  const code = randomRoomCode();
  const maxPlayers = clampInt(config.maxPlayers, 2, 6, 6);
  const startingChips = clampInt(config.startingChips, 100, 1000000, 1000);
  const ante = clampInt(config.ante, 1, 10000, 10);
  const maxRounds = parseMaxRounds(config.maxRounds, 10);
  const allowFirstRoundCompare = Boolean(config.allowFirstRoundCompare);

  const hostId = randomId();
  const hostPlayer = {
    id: hostId,
    name: sanitizeName(hostName) || '房主',
    chips: startingChips,
    totalBuyIn: startingChips,
    hasSeen: false,
    folded: false,
    outOfHand: false,
    totalBet: 0,
    lastAction: '',
    lastActionType: '',
    handsWon: 0,
    connected: true
  };

  const room = {
    code,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    hostId,
    config: {
      maxPlayers,
      startingChips,
      ante,
      stakeTiers: buildStakeTiers(ante),
      maxRounds,
      allowFirstRoundCompare
    },
    phase: 'lobby', // 'lobby' | 'playing' | 'compare_pending' | 'settle_pending' | 'round_over'
    handNumber: 0,
    dealerIndex: -1,
    turnIndex: 0,
    roundNumber: 1,
    turnsInRound: 0,
    currentStake: ante,
    pot: 0,
    pendingCompare: null, // { initiatorId, targetId, cost }
    lastWinners: [],      // [{ id, name, amount }]
    players: [hostPlayer],
    logs: [
      { time: nowTimeStr(), type: 'system', text: `${hostPlayer.name} 创建了实牌筹码房（房间号 ${code}）` }
    ],
    undoStack: [],
    clients: new Map() // Map<clientId, { res, playerId }>
  };

  rooms.set(code, room);
  return { room, hostPlayer };
}

function clampInt(val, min, max, fallback) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseMaxRounds(val, fallback) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) return fallback;
  if (n === 0) return 0; // 0 means unlimited rounds (无封顶)
  return Math.max(3, Math.min(50, n));
}

function sanitizeName(name) {
  return String(name || '').trim().slice(0, 12);
}

function addRoomLog(room, text, type) {
  room.logs.unshift({ time: nowTimeStr(), type: type || 'info', text });
  if (room.logs.length > 60) room.logs.pop();
}

function pushUndoSnapshot(room) {
  const snapshot = {
    phase: room.phase,
    handNumber: room.handNumber,
    dealerIndex: room.dealerIndex,
    turnIndex: room.turnIndex,
    roundNumber: room.roundNumber,
    turnsInRound: room.turnsInRound,
    currentStake: room.currentStake,
    pot: room.pot,
    pendingCompare: room.pendingCompare ? { ...room.pendingCompare } : null,
    lastWinners: room.lastWinners.map(w => ({ ...w })),
    players: room.players.map(p => ({ ...p }))
  };
  room.undoStack.push(snapshot);
  if (room.undoStack.length > 15) room.undoStack.shift();
}

function restoreUndoSnapshot(room) {
  if (room.undoStack.length === 0) return false;
  const snap = room.undoStack.pop();
  room.phase = snap.phase;
  room.handNumber = snap.handNumber;
  room.dealerIndex = snap.dealerIndex;
  room.turnIndex = snap.turnIndex;
  room.roundNumber = snap.roundNumber;
  room.turnsInRound = snap.turnsInRound;
  room.currentStake = snap.currentStake;
  room.pot = snap.pot;
  room.pendingCompare = snap.pendingCompare;
  room.lastWinners = snap.lastWinners;

  // Preserve current connected status and any newly joined players safely
  const connectedMap = new Map(room.players.map(p => [p.id, p.connected]));
  room.players = snap.players.map(p => ({
    ...p,
    connected: connectedMap.has(p.id) ? connectedMap.get(p.id) : p.connected
  }));
  return true;
}

function getActivePlayers(room) {
  return room.players.filter(p => !p.folded && !p.outOfHand);
}

function serializeRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    config: room.config,
    phase: room.phase,
    handNumber: room.handNumber,
    dealerIndex: room.dealerIndex,
    turnIndex: room.turnIndex,
    roundNumber: room.roundNumber,
    turnsInRound: room.turnsInRound,
    currentStake: room.currentStake,
    pot: room.pot,
    pendingCompare: room.pendingCompare,
    lastWinners: room.lastWinners,
    canUndo: room.undoStack.length > 0,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      chips: p.chips,
      totalBuyIn: p.totalBuyIn,
      netProfit: p.chips - p.totalBuyIn,
      hasSeen: p.hasSeen,
      folded: p.folded,
      outOfHand: p.outOfHand,
      totalBet: p.totalBet,
      lastAction: p.lastAction,
      lastActionType: p.lastActionType,
      handsWon: p.handsWon,
      connected: p.connected
    })),
    logs: room.logs
  };
}

function broadcastRoom(room) {
  room.updatedAt = Date.now();
  const payload = `event: state\ndata: ${JSON.stringify(serializeRoom(room))}\n\n`;
  for (const [clientId, client] of room.clients.entries()) {
    try {
      client.res.write(payload);
    } catch (_) {
      room.clients.delete(clientId);
    }
  }
}

function updatePlayerConnectivity(room, playerId) {
  const player = room.players.find(p => p.id === playerId);
  if (!player) return;
  let online = false;
  for (const c of room.clients.values()) {
    if (c.playerId === playerId) {
      online = true;
      break;
    }
  }
  if (player.connected !== online) {
    player.connected = online;
    broadcastRoom(room);
  }
}

// ===================== ROOM GAMEPLAY LOGIC =====================
function startNewHand(room, actorId) {
  if (room.phase === 'playing' || room.phase === 'compare_pending' || room.phase === 'settle_pending') {
    throw new HttpError(400, '当前牌局尚未结束，请先结算本局。');
  }

  const eligible = room.players.filter(p => p.chips >= room.config.ante);
  if (eligible.length < 2) {
    throw new HttpError(400, `至少需要 2 位筹码 ≥ 底注(${room.config.ante}) 的玩家才能开局，请先给筹码不足的玩家补码。`);
  }

  pushUndoSnapshot(room);

  room.handNumber++;
  room.phase = 'playing';
  room.pot = 0;
  room.currentStake = room.config.ante;
  room.roundNumber = 1;
  room.turnsInRound = 0;
  room.pendingCompare = null;
  room.lastWinners = [];

  // Mark players with enough chips as in hand
  room.players.forEach(p => {
    p.hasSeen = false;
    p.totalBet = 0;
    if (p.chips >= room.config.ante) {
      p.folded = false;
      p.outOfHand = false;
      p.chips -= room.config.ante;
      p.totalBet = room.config.ante;
      room.pot += room.config.ante;
      p.lastAction = `底注 ${room.config.ante}`;
      p.lastActionType = 'neutral';
    } else {
      p.folded = true;
      p.outOfHand = true;
      p.lastAction = '筹码不足旁观';
      p.lastActionType = 'fold';
    }
  });

  // Rotate dealer to next eligible player
  let nextDealer = room.dealerIndex;
  for (let i = 0; i < room.players.length; i++) {
    nextDealer = (nextDealer + 1) % room.players.length;
    if (!room.players[nextDealer].outOfHand) {
      room.dealerIndex = nextDealer;
      break;
    }
  }

  // First turn: player clockwise after dealer
  let firstTurn = room.dealerIndex;
  for (let i = 0; i < room.players.length; i++) {
    firstTurn = (firstTurn + 1) % room.players.length;
    if (!room.players[firstTurn].outOfHand) {
      room.turnIndex = firstTurn;
      break;
    }
  }

  const dealerName = room.players[room.dealerIndex].name;
  addRoomLog(room, `=== 第 ${room.handNumber} 局开始！请线下发真牌（庄家：${dealerName}，底注 ${room.config.ante}）===`, 'system');
  broadcastRoom(room);
}

function advanceTurnOrFinish(room) {
  const active = getActivePlayers(room);
  if (active.length === 1) {
    awardPotToWinners(room, [active[0].id], '其余玩家均已弃牌/出局');
    return;
  }

  room.turnsInRound++;
  if (room.turnsInRound >= active.length) {
    room.roundNumber++;
    room.turnsInRound = 0;
    if (room.config.maxRounds > 0 && room.roundNumber > room.config.maxRounds) {
      room.phase = 'settle_pending';
      addRoomLog(room, `已达封顶 ${room.config.maxRounds} 轮！请线下全体亮牌，由房主或玩家点选本局赢家结算底池。`, 'compare');
      broadcastRoom(room);
      return;
    }
  }

  // Next active player clockwise
  let next = room.turnIndex;
  for (let i = 0; i < room.players.length; i++) {
    next = (next + 1) % room.players.length;
    if (!room.players[next].folded && !room.players[next].outOfHand) {
      room.turnIndex = next;
      break;
    }
  }
  broadcastRoom(room);
}

function awardPotToWinners(room, winnerIds, reason) {
  const winners = winnerIds
    .map(id => room.players.find(p => p.id === id))
    .filter(Boolean);

  if (winners.length === 0) {
    throw new HttpError(400, '请至少选择一位赢家。');
  }

  const potToDistribute = room.pot;
  const share = Math.floor(potToDistribute / winners.length);
  let remainder = potToDistribute - share * winners.length;

  room.lastWinners = [];
  winners.forEach(w => {
    const gain = share + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
    w.chips += gain;
    w.handsWon += 1;
    w.lastAction = `赢走 ${gain}！`;
    w.lastActionType = 'win';
    room.lastWinners.push({ id: w.id, name: w.name, amount: gain });
  });

  room.phase = 'round_over';
  room.pendingCompare = null;

  const winText = room.lastWinners.map(w => `${w.name}(+${w.amount})`).join('、');
  addRoomLog(room, `🏆 第 ${room.handNumber} 局结算（${reason}）：${winText} 赢得底池 ${potToDistribute}！`, 'win');
  broadcastRoom(room);
}

function handleRoomAction(room, body) {
  const { playerId, action } = body;
  const actor = room.players.find(p => p.id === playerId);
  if (!actor) throw new HttpError(403, '你不在该房间中。');

  const isHost = room.hostId === playerId;

  // --- Non-turn actions ---
  if (action === 'update_config') {
    if (!isHost) throw new HttpError(403, '仅房主可修改房间配置。');
    if (room.phase === 'playing' || room.phase === 'compare_pending' || room.phase === 'settle_pending') {
      throw new HttpError(400, '牌局进行中无法修改规则，请在本局结算后修改。');
    }
    const cfg = body.config || {};
    if (cfg.ante !== undefined) {
      room.config.ante = clampInt(cfg.ante, 1, 10000, room.config.ante);
      room.config.stakeTiers = buildStakeTiers(room.config.ante);
    }
    if (cfg.startingChips !== undefined) {
      room.config.startingChips = clampInt(cfg.startingChips, 100, 1000000, room.config.startingChips);
    }
    if (cfg.maxPlayers !== undefined) {
      room.config.maxPlayers = clampInt(cfg.maxPlayers, Math.max(2, room.players.length), 6, room.config.maxPlayers);
    }
    if (cfg.maxRounds !== undefined) {
      room.config.maxRounds = parseMaxRounds(cfg.maxRounds, room.config.maxRounds);
    }
    if (cfg.allowFirstRoundCompare !== undefined) {
      room.config.allowFirstRoundCompare = Boolean(cfg.allowFirstRoundCompare);
    }
    const roundLabel = room.config.maxRounds === 0 ? '无封顶' : `封顶 ${room.config.maxRounds} 轮`;
    addRoomLog(room, `房主更新了房间规则：底注 ${room.config.ante}，初始筹码 ${room.config.startingChips.toLocaleString()}，${roundLabel}`, 'system');
    broadcastRoom(room);
    return;
  }

  if (action === 'start_hand') {
    // Allow host (or any player when round_over) to deal next hand for convenience at real table
    if (room.phase === 'lobby' && !isHost) {
      throw new HttpError(403, '请等待房主点击开始第一局。');
    }
    startNewHand(room, playerId);
    return;
  }

  if (action === 'rebuy') {
    const targetId = body.targetId || playerId;
    const target = room.players.find(p => p.id === targetId);
    if (!target) throw new HttpError(404, '未找到目标玩家。');
    if (targetId !== playerId && !isHost) {
      throw new HttpError(403, '仅房主可为其他玩家补码。');
    }
    const amount = clampInt(body.amount, 10, 1000000, room.config.startingChips);
    pushUndoSnapshot(room);
    target.chips += amount;
    target.totalBuyIn += amount;
    addRoomLog(room, `🪙 ${target.name} 补充筹码 +${amount.toLocaleString()}（当前 ${target.chips.toLocaleString()}，累计买入 ${target.totalBuyIn.toLocaleString()}）`, 'system');
    broadcastRoom(room);
    return;
  }

  if (action === 'move_seat') {
    if (!isHost) throw new HttpError(403, '仅房主可调整座位顺序。');
    if (room.phase === 'playing' || room.phase === 'compare_pending' || room.phase === 'settle_pending') {
      throw new HttpError(400, '请在本局结束后调整座位顺序。');
    }
    const idx = room.players.findIndex(p => p.id === body.targetId);
    const dir = body.direction === 'up' ? -1 : 1;
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= room.players.length) return;
    const tmp = room.players[idx];
    room.players[idx] = room.players[targetIdx];
    room.players[targetIdx] = tmp;
    addRoomLog(room, `房主调整了座位顺序，方便对齐现实围坐方向。`, 'system');
    broadcastRoom(room);
    return;
  }

  if (action === 'kick_player') {
    if (!isHost) throw new HttpError(403, '仅房主可移出玩家。');
    const targetId = body.targetId;
    if (targetId === room.hostId) throw new HttpError(400, '房主不能移出自己。');
    if (room.phase === 'playing' || room.phase === 'compare_pending' || room.phase === 'settle_pending') {
      throw new HttpError(400, '牌局进行中不能移出玩家，请先结束本局或让其弃牌。');
    }
    const idx = room.players.findIndex(p => p.id === targetId);
    if (idx >= 0) {
      const removed = room.players.splice(idx, 1)[0];
      addRoomLog(room, `房主将 ${removed.name} 移出了房间。`, 'system');
      broadcastRoom(room);
    }
    return;
  }

  if (action === 'undo') {
    if (!isHost) throw new HttpError(403, '仅房主可撤销上一步。');
    if (!restoreUndoSnapshot(room)) {
      throw new HttpError(400, '没有可撤销的操作记录。');
    }
    addRoomLog(room, `↩️ 房主撤销了上一步操作。`, 'warn');
    broadcastRoom(room);
    return;
  }

  // --- Peek (can be done anytime while active in playing phase!) ---
  if (action === 'peek') {
    if (room.phase !== 'playing') throw new HttpError(400, '当前不在下注阶段。');
    if (actor.folded || actor.outOfHand) throw new HttpError(400, '你已不在本局中。');
    if (actor.hasSeen) return;
    pushUndoSnapshot(room);
    actor.hasSeen = true;
    actor.lastAction = '已看牌';
    actor.lastActionType = 'peek';
    addRoomLog(room, `👀 ${actor.name} 看牌了（后续下注按 2 倍单注计算）`, 'info');
    broadcastRoom(room);
    return;
  }

  // --- Compare Resolution (when compare_pending) ---
  if (action === 'resolve_compare') {
    if (room.phase !== 'compare_pending' || !room.pendingCompare) {
      throw new HttpError(400, '当前没有待裁定的比牌。');
    }
    const { initiatorId, targetId } = room.pendingCompare;
    if (!isHost && playerId !== initiatorId && playerId !== targetId) {
      throw new HttpError(403, '仅比牌双方或房主可确认比牌结果。');
    }
    const winnerId = body.winnerId;
    if (winnerId !== initiatorId && winnerId !== targetId) {
      throw new HttpError(400, '无效的胜者。');
    }
    const loserId = winnerId === initiatorId ? targetId : initiatorId;
    const winner = room.players.find(p => p.id === winnerId);
    const loser = room.players.find(p => p.id === loserId);

    pushUndoSnapshot(room);
    loser.folded = true;
    loser.lastAction = '比牌出局';
    loser.lastActionType = 'fold';
    winner.lastAction = '比牌胜出';
    winner.lastActionType = 'win';

    const note = body.special235 ? ' ⚡【235吃豹子】' : (body.wasTie ? '（同牌主动方负）' : '');
    addRoomLog(room, `⚔️ 比牌结果：${winner.name} 战胜 ${loser.name}${note}`, body.special235 ? 'special' : 'compare');

    room.phase = 'playing';
    room.pendingCompare = null;
    advanceTurnOrFinish(room);
    return;
  }

  if (action === 'cancel_compare') {
    if (room.phase !== 'compare_pending' || !room.pendingCompare) {
      throw new HttpError(400, '当前没有待裁定的比牌。');
    }
    if (!isHost && playerId !== room.pendingCompare.initiatorId) {
      throw new HttpError(403, '仅发起方或房主可取消误点比牌。');
    }
    restoreUndoSnapshot(room);
    addRoomLog(room, `↩️ 已取消本次比牌并退回比牌筹码。`, 'warn');
    broadcastRoom(room);
    return;
  }

  // --- Force Showdown / Settle ---
  if (action === 'trigger_settle') {
    if (!isHost) throw new HttpError(403, '仅房主可手动发起全体亮牌结算。');
    if (room.phase !== 'playing') throw new HttpError(400, '当前不在下注阶段。');
    pushUndoSnapshot(room);
    room.phase = 'settle_pending';
    addRoomLog(room, `🏁 房主发起了全体亮牌结算，请线下比大小后选择本局赢家。`, 'compare');
    broadcastRoom(room);
    return;
  }

  if (action === 'confirm_settle') {
    if (room.phase !== 'settle_pending') throw new HttpError(400, '当前不在结算阶段。');
    const active = getActivePlayers(room);
    const isActivePlayer = active.some(p => p.id === playerId);
    if (!isHost && !isActivePlayer) {
      throw new HttpError(403, '仅房主或在局玩家可确认结算。');
    }
    const winnerIds = Array.isArray(body.winnerIds) ? body.winnerIds : [];
    const validIds = winnerIds.filter(id => active.some(p => p.id === id));
    if (validIds.length === 0) throw new HttpError(400, '请选择至少一位仍在局的赢家。');

    pushUndoSnapshot(room);
    awardPotToWinners(room, validIds, validIds.length > 1 ? '亮牌平分底池' : '亮牌比大小');
    return;
  }

  // --- Turn-based betting actions ---
  if (room.phase !== 'playing') {
    throw new HttpError(400, '当前无法执行下注操作。');
  }

  const currentPlayer = room.players[room.turnIndex];
  const actingAsProxy = isHost && body.proxyPlayerId && body.proxyPlayerId === currentPlayer.id;
  const activeActor = actingAsProxy ? currentPlayer : actor;

  if (currentPlayer.id !== activeActor.id) {
    throw new HttpError(400, `当前轮到「${currentPlayer.name}」行动。`);
  }

  if (action === 'fold') {
    pushUndoSnapshot(room);
    activeActor.folded = true;
    activeActor.lastAction = '弃牌';
    activeActor.lastActionType = 'fold';
    addRoomLog(room, `🏳️ ${activeActor.name} 弃牌${actingAsProxy ? '（房主代操作）' : ''}`, 'fold');
    advanceTurnOrFinish(room);
    return;
  }

  if (action === 'call') {
    const cost = activeActor.hasSeen ? room.currentStake * 2 : room.currentStake;
    pushUndoSnapshot(room);
    const actual = Math.min(activeActor.chips, cost);
    activeActor.chips -= actual;
    activeActor.totalBet += actual;
    room.pot += actual;

    const isAllIn = actual < cost || activeActor.chips === 0;
    const label = activeActor.hasSeen ? '跟注' : '闷跟';
    activeActor.lastAction = isAllIn ? `全下 ${actual}` : `${label} ${actual}`;
    activeActor.lastActionType = isAllIn ? 'raise' : 'call';
    addRoomLog(room, `🪙 ${activeActor.name} ${activeActor.lastAction}（底池 ${room.pot}）`, isAllIn ? 'raise' : 'bet');

    if (isAllIn) {
      room.phase = 'settle_pending';
      addRoomLog(room, `💥 ${activeActor.name} 已全下！请线下开牌比大小并点选赢家结算。`, 'compare');
      broadcastRoom(room);
      return;
    }

    advanceTurnOrFinish(room);
    return;
  }

  if (action === 'raise') {
    const newTier = Number(body.tier);
    if (!room.config.stakeTiers.includes(newTier) || newTier <= room.currentStake) {
      throw new HttpError(400, '无效的加注档位。');
    }
    const cost = activeActor.hasSeen ? newTier * 2 : newTier;
    if (activeActor.chips < cost) {
      throw new HttpError(400, `筹码不足，加注到 ${newTier} 需要投入 ${cost} 筹码。`);
    }
    pushUndoSnapshot(room);
    room.currentStake = newTier;
    activeActor.chips -= cost;
    activeActor.totalBet += cost;
    room.pot += cost;

    const label = activeActor.hasSeen ? '加注' : '闷加';
    activeActor.lastAction = `${label} ${cost}`;
    activeActor.lastActionType = 'raise';
    addRoomLog(room, `⬆️ ${activeActor.name} ${label}到单注 ${newTier}，投入 ${cost}（底池 ${room.pot}）`, 'raise');

    if (activeActor.chips === 0) {
      room.phase = 'settle_pending';
      addRoomLog(room, `💥 ${activeActor.name} 筹码已全下！请线下开牌结算。`, 'compare');
      broadcastRoom(room);
      return;
    }

    advanceTurnOrFinish(room);
    return;
  }

  if (action === 'compare') {
    const minCompareRound = room.config.allowFirstRoundCompare ? 1 : 2;
    if (room.roundNumber < minCompareRound) {
      throw new HttpError(400, `第 ${minCompareRound} 轮起才可发起比牌。`);
    }
    const target = room.players.find(p => p.id === body.targetId && !p.folded && !p.outOfHand && p.id !== activeActor.id);
    if (!target) throw new HttpError(400, '请选择有效的在局比牌对手。');

    const cost = room.currentStake * 2;
    pushUndoSnapshot(room);
    const actual = Math.min(activeActor.chips, cost);
    activeActor.chips -= actual;
    activeActor.totalBet += actual;
    room.pot += actual;

    activeActor.lastAction = `比牌 ${actual}`;
    activeActor.lastActionType = 'raise';
    room.phase = 'compare_pending';
    room.pendingCompare = {
      initiatorId: activeActor.id,
      targetId: target.id,
      cost: actual
    };

    addRoomLog(room, `⚔️ ${activeActor.name} 投入 ${actual} 发起与 ${target.name} 比牌！请线下亮牌后确认胜者。`, 'compare');
    broadcastRoom(room);
    return;
  }

  throw new HttpError(400, `未知操作：${action}`);
}

// ===================== HTTP UTILITIES =====================
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 65536) {
        reject(new HttpError(413, '请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new HttpError(400, 'JSON 格式无效'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(req, res, pathname) {
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const fullPath = path.resolve(PUBLIC_ROOT, '.' + relPath);
  // Prevent directory traversal and block server-only files
  const blockedNames = ['server.js', 'package.json', 'Dockerfile', 'render.yaml', 'DEPLOY.md'];
  if (!fullPath.startsWith(PUBLIC_ROOT) || blockedNames.includes(path.basename(fullPath))) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  fs.stat(fullPath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

// ===================== HTTP SERVER =====================
const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  // Healthcheck for Render / Railway / Fly / Docker
  if (req.method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, { ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) });
  }

  // Server network info so local host can build phone-reachable LAN invite links instead of 127.0.0.1
  if (req.method === 'GET' && pathname === '/api/server-info') {
    const lanIps = getLanAddresses();
    return sendJson(res, 200, {
      port: PORT,
      lanIps,
      primaryLanIp: lanIps[0] || null,
      publicUrl: process.env.PUBLIC_URL || null
    });
  }

  // API Routing
  if (pathname.startsWith('/api/')) {
    try {
      // POST /api/rooms -> create room
      if (req.method === 'POST' && pathname === '/api/rooms') {
        const body = await readJsonBody(req);
        const { room, hostPlayer } = createRoomState(body.name, body.config || {});
        return sendJson(res, 201, {
          roomCode: room.code,
          playerId: hostPlayer.id,
          state: serializeRoom(room)
        });
      }

      // Match /api/rooms/:code/...
      const match = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)(?:\/([a-z]+))?$/);
      if (!match) {
        return sendJson(res, 404, { error: '接口不存在' });
      }

      const code = match[1].toUpperCase();
      const sub = match[2] || '';
      const room = rooms.get(code);

      if (!room) {
        return sendJson(res, 404, { error: `房间 ${code} 不存在或已过期` });
      }

      // GET /api/rooms/:code -> snapshot
      if (req.method === 'GET' && !sub) {
        return sendJson(res, 200, { state: serializeRoom(room) });
      }

      // POST /api/rooms/:code/join
      if (req.method === 'POST' && sub === 'join') {
        const body = await readJsonBody(req);
        // Reconnect existing playerId if provided
        if (body.playerId) {
          const existing = room.players.find(p => p.id === body.playerId);
          if (existing) {
            if (body.name && sanitizeName(body.name)) {
              existing.name = sanitizeName(body.name);
            }
            existing.connected = true;
            broadcastRoom(room);
            return sendJson(res, 200, {
              roomCode: room.code,
              playerId: existing.id,
              reconnected: true,
              state: serializeRoom(room)
            });
          }
        }

        if (room.players.length >= room.config.maxPlayers) {
          throw new HttpError(400, `房间已满（上限 ${room.config.maxPlayers} 人）。`);
        }

        const cleanName = sanitizeName(body.name);
        if (!cleanName) throw new HttpError(400, '请输入你的昵称。');

        const newPlayer = {
          id: randomId(),
          name: cleanName,
          chips: room.config.startingChips,
          totalBuyIn: room.config.startingChips,
          hasSeen: false,
          folded: room.phase === 'playing' || room.phase === 'compare_pending' || room.phase === 'settle_pending',
          outOfHand: room.phase === 'playing' || room.phase === 'compare_pending' || room.phase === 'settle_pending',
          totalBet: 0,
          lastAction: room.phase === 'lobby' ? '已入座' : '等待下局加入',
          lastActionType: 'neutral',
          handsWon: 0,
          connected: true
        };

        room.players.push(newPlayer);
        addRoomLog(room, `👋 ${newPlayer.name} 加入了房间（当前 ${room.players.length}/${room.config.maxPlayers} 人）`, 'system');
        broadcastRoom(room);

        return sendJson(res, 200, {
          roomCode: room.code,
          playerId: newPlayer.id,
          reconnected: false,
          state: serializeRoom(room)
        });
      }

      // POST /api/rooms/:code/action
      if (req.method === 'POST' && sub === 'action') {
        const body = await readJsonBody(req);
        handleRoomAction(room, body);
        return sendJson(res, 200, { ok: true, state: serializeRoom(room) });
      }

      // GET /api/rooms/:code/events?playerId=...  (SSE stream)
      if (req.method === 'GET' && sub === 'events') {
        const playerId = parsedUrl.searchParams.get('playerId') || '';
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no'
        });

        const clientId = randomId();
        room.clients.set(clientId, { res, playerId });
        updatePlayerConnectivity(room, playerId);

        // Send initial state immediately
        res.write(`event: state\ndata: ${JSON.stringify(serializeRoom(room))}\n\n`);

        req.on('close', () => {
          room.clients.delete(clientId);
          updatePlayerConnectivity(room, playerId);
        });
        return;
      }

      return sendJson(res, 405, { error: '不支持的请求方法' });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return sendJson(res, status, { error: err.message || '服务器内部错误' });
    }
  }

  // Static files
  if (req.method === 'GET' || req.method === 'HEAD') {
    return serveStaticFile(req, res, pathname);
  }

  res.writeHead(405);
  res.end('Method Not Allowed');
});

// Heartbeat every 20s to keep SSE alive behind cloud proxies (Render/Nginx/Cloudflare)
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (room.clients.size === 0 && now - room.updatedAt > ROOM_TTL_MS) {
      rooms.delete(code);
      continue;
    }
    for (const [clientId, client] of room.clients.entries()) {
      try {
        client.res.write(': ping\n\n');
      } catch (_) {
        room.clients.delete(clientId);
      }
    }
  }
}, 20000);

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const candidates = [];
  const virtualPattern = /vmware|vmnet|virtual|vbox|hyper-v|vethernet|docker|wsl|tailscale|zerotier|loopback|isatap|teredo/i;
  const preferredPattern = /wi-?fi|wlan|wireless|ethernet|以太网|en0|eth0/i;

  for (const name of Object.keys(nets)) {
    const isVirtual = virtualPattern.test(name);
    const isPreferred = preferredPattern.test(name);
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        // VirtualBox Host-Only commonly uses 192.168.56.1 even when adapter is renamed "以太网 3"
        const looksVirtualIp = net.address === '192.168.56.1' || net.address.endsWith('.1');
        let score = 0;
        if (isPreferred) score += 10;
        if (!isVirtual) score += 20;
        if (!looksVirtualIp) score += 15;
        candidates.push({ address: net.address, name, score });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.map(c => c.address);
}

server.listen(PORT, HOST, () => {
  console.log(`\n♠️  扎金花多人实牌筹码房服务已启动！`);
  console.log(`   本机访问：http://localhost:${PORT}`);
  const lans = getLanAddresses();
  if (lans.length > 0) {
    lans.forEach(ip => console.log(`   局域网访问（同 Wi-Fi 手机）：http://${ip}:${PORT}`));
  }
  console.log(`   健康检查：http://localhost:${PORT}/health\n`);
});
