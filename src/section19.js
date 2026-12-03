/*MP19-START*/
/* ============================================================
   SECTION 19: MULTIPLAYER （マルチプレイ／オンライン・ホスト型）
   設計の正本: MULTIPLAYER_PLAN.md（階段1〜6＋追加決定事項）
   - ホスト権威方式：ホストの端末が状態を持ち、参加者は入力だけ送る。
   - トランスポートは抽象化（PeerJS Cloud / ローカルループバック差し替え可）。
   - シングルプレイ側の既存コードには触れない（入口ボタンと本節の追加のみ）。
   ============================================================ */
const MP_VERSION = "mp-1.0.0";
window.MP_VERSION = MP_VERSION;
const MP_PEER_PREFIX = "whmp1-";
const MP_PEERJS_URL = "https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js";

/* ---------- 設定（この端末の好みだけを保存する） ---------- */
const MpPrefs = {
  load() {
    try { return Object.assign({ name: "", chatSound: true, transport: "peerjs", saveRecv: "ask", sendPortrait: false, portraitStyle: "silhouette" }, JSON.parse(localStorage.getItem("whMpPrefs") || "{}")); }
    catch (e) { return { name: "", chatSound: true, transport: "peerjs", saveRecv: "ask", sendPortrait: false, portraitStyle: "silhouette" }; }
  },
  save(p) { try { localStorage.setItem("whMpPrefs", JSON.stringify(p)); } catch (e) {} },
};
window.MpPrefs = MpPrefs;

/* ---------- トランスポート層 ---------- */
// ループバック用バス：同一ページ内／テストでは window.__MP_BUS__ を共有して複数端末を模す
function mpMakeBus() { return { hosts: new Map(), seq: 1 }; }
function mpBus() {
  if (typeof window !== "undefined" && window.__MP_BUS__) return window.__MP_BUS__;
  if (!window.__mpBusLocal) window.__mpBusLocal = mpMakeBus();
  return window.__mpBusLocal;
}
window.mpMakeBus = mpMakeBus;
function mpLinkPair() {
  const mk = () => ({
    id: null, _peer: null, _onMsg: null, _onClose: null, _closed: false,
    send(o) { const p = this._peer; if (this._closed || !p) return; const s = JSON.stringify(o); setTimeout(() => { if (!p._closed && p._onMsg) p._onMsg(JSON.parse(s)); }, 0); },
    onMessage(f) { this._onMsg = f; },
    onClose(f) { this._onClose = f; },
    close() { if (this._closed) return; this._closed = true; const p = this._peer; setTimeout(() => { if (p && !p._closed) { p._closed = true; if (p._onClose) p._onClose(); } if (this._onClose) this._onClose(); }, 0); },
  });
  const a = mk(), b = mk(); a._peer = b; b._peer = a; return [a, b];
}
const MpLoopback = {
  kind: "loopback",
  host(code, onConn) {
    const bus = mpBus();
    if (bus.hosts.has(code)) return Promise.reject(new Error("code-in-use"));
    bus.hosts.set(code, onConn);
    return Promise.resolve({ close() { if (bus.hosts.get(code) === onConn) bus.hosts.delete(code); } });
  },
  join(code) {
    const bus = mpBus();
    const onConn = bus.hosts.get(code);
    if (!onConn) return Promise.reject(new Error("room-not-found"));
    const pair = mpLinkPair();
    pair[1].id = "guest-" + (bus.seq++);
    pair[0].id = pair[1].id;
    onConn(pair[1]);
    return Promise.resolve(pair[0]);
  },
};
let _peerJsLoading = null;
function mpLoadPeerJs() {
  if (typeof window.Peer !== "undefined") return Promise.resolve();
  if (_peerJsLoading) return _peerJsLoading;
  _peerJsLoading = new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = MP_PEERJS_URL; s.async = true;
    s.onload = () => res(); s.onerror = () => rej(new Error("peerjs-load-failed"));
    document.head.appendChild(s);
  });
  return _peerJsLoading;
}
function mpWrapPeerConn(pc, id) {
  const c = {
    id: id || pc.peer || ("peer-" + Math.random().toString(36).slice(2, 8)),
    _onMsg: null, _onClose: null,
    send(o) { try { if (pc.open) pc.send(o); } catch (e) {} },
    onMessage(f) { this._onMsg = f; },
    onClose(f) { this._onClose = f; },
    close() { try { pc.close(); } catch (e) {} },
  };
  pc.on("data", (d) => { if (c._onMsg) { try { c._onMsg(typeof d === "string" ? JSON.parse(d) : d); } catch (e) {} } });
  pc.on("close", () => { if (c._onClose) c._onClose(); });
  pc.on("error", () => { if (c._onClose) c._onClose(); });
  return c;
}
const MpPeerJs = {
  kind: "peerjs",
  async host(code, onConn) {
    await mpLoadPeerJs();
    return new Promise((resolve, reject) => {
      const peer = new window.Peer(MP_PEER_PREFIX + code);
      let settled = false;
      peer.on("open", () => { settled = true; resolve({ close() { try { peer.destroy(); } catch (e) {} } }); });
      peer.on("error", (err) => { if (!settled) { settled = true; reject(new Error("peerjs-" + (err && err.type || "error"))); } });
      peer.on("connection", (pc) => {
        pc.on("open", () => onConn(mpWrapPeerConn(pc)));
      });
    });
  },
  async join(code) {
    await mpLoadPeerJs();
    return new Promise((resolve, reject) => {
      const peer = new window.Peer();
      let settled = false;
      peer.on("open", () => {
        const pc = peer.connect(MP_PEER_PREFIX + code, { reliable: true });
        pc.on("open", () => { settled = true; const w = mpWrapPeerConn(pc); w._peerObj = peer; resolve(w); });
        pc.on("error", () => { if (!settled) { settled = true; reject(new Error("peerjs-connect-failed")); } });
      });
      peer.on("error", (err) => { if (!settled) { settled = true; reject(new Error("peerjs-" + (err && err.type || "error"))); } });
      setTimeout(() => { if (!settled) { settled = true; reject(new Error("peerjs-timeout")); } }, 20000);
    });
  },
};
function mpTransport() {
  const p = MpPrefs.load();
  const forced = (typeof window !== "undefined" && window.__MP_TRANSPORT__) || p.transport;
  return forced === "loopback" ? MpLoopback : MpPeerJs;
}
window.MpLoopback = MpLoopback; window.MpPeerJs = MpPeerJs;

/* ---------- チャット通知音（専用・WebAudio合成） ---------- */
const MpChatSound = {
  _ctx: null,
  play() {
    const p = MpPrefs.load();
    if (!p.chatSound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this._ctx) this._ctx = new AC();
      const ctx = this._ctx, t = ctx.currentTime;
      [880, 1318].forEach((f, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + i * 0.09);
        g.gain.exponentialRampToValueAtTime(0.12, t + i * 0.09 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.16);
        o.connect(g); g.connect(ctx.destination);
        o.start(t + i * 0.09); o.stop(t + i * 0.09 + 0.2);
      });
    } catch (e) {}
  },
};
window.MpChatSound = MpChatSound;

/* ---------- 本体 ---------- */
const Mp = {
  role: null, code: null, transport: null, hostHandle: null, guestConn: null,
  settings: null, members: [], pending: [], phase: "none",
  myId: null, chat: [], chatOpen: false, _joinResolve: null, _diceLog: [],
  _portraits: {}, _portraitSent: "", _kicked: false,
  spectator: false, _explorers: {}, _explorerOpen: false,
  prefs() { return MpPrefs.load(); },
  myName() { return (this.prefs().name || "").trim() || "名無し"; },
  me() { return this.members.find((m) => m.id === this.myId) || null; },
  displayName(m) { return m ? m.name + (m.ho ? `（HO${m.ho}）` : "") : ""; },
  hoCount() { return this.settings && this.settings.ho5 ? 5 : 4; },

  /* ===== 入口・モーダル ===== */
  openEntry() {
    this.closeModals();
    const n = $("mpMyName"); if (n) n.value = this.prefs().name || "";
    const pc = $("mpSendPortraitChk"); if (pc) pc.checked = !!this.prefs().sendPortrait;
    const ps = $("mpPortraitStyleSel"); if (ps) ps.value = this.prefs().portraitStyle || "silhouette";
    $("mpEntryModal").style.display = "flex";
    if (window.SoundFX) SoundFX.play("select");
  },
  openCreate() { this.closeModals(); $("mpCreateModal").style.display = "flex"; if (window.SoundFX) SoundFX.play("select"); },
  openJoin(code) {
    this.closeModals();
    if (code) $("mpJoinCode").value = code;
    $("mpJoinModal").style.display = "flex";
    if (window.SoundFX) SoundFX.play("select");
  },
  closeModals() { for (const id of ["mpEntryModal", "mpCreateModal", "mpJoinModal"]) { const el = $(id); if (el) el.style.display = "none"; } },
  entryChanged() { $("mpPassWrap").style.display = $("mpSetEntry").value === "password" ? "" : "none"; },
  _saveName() { const p = this.prefs(); p.name = ($("mpMyName") ? $("mpMyName").value : "").trim(); const pc = $("mpSendPortraitChk"); if (pc) p.sendPortrait = !!pc.checked; const ps = $("mpPortraitStyleSel"); if (ps) p.portraitStyle = ps.value === "default" ? "default" : "silhouette"; MpPrefs.save(p); },

  genCode(len) {
    const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    const n = [4, 5, 6].includes(len | 0) ? len | 0 : 6;
    let c = ""; for (let i = 0; i < n; i++) c += chars[Math.floor(Math.random() * chars.length)];
    return c;
  },

  /* ===== ホスト：部屋作成 ===== */
  async createRoom() {
    this._saveName();
    const err = $("mpCreateErr"); err.textContent = "";
    const entry = $("mpSetEntry").value;
    const pass = ($("mpSetPass").value || "").trim();
    if (entry === "password" && !/^\d{4}$/.test(pass)) { err.textContent = "パスワードは4桁の数字で入力してください。"; return; }
    this.settings = {
      maxPlayers: parseInt($("mpSetMax").value, 10) || 4,
      entry, pass: entry === "password" ? pass : "",
      rule: $("mpSetRule").value, timeLimit: parseInt($("mpSetTime").value, 10) || 90,
      ho5: !!$("mpSetHo5").checked, ver: MP_VERSION,
      codeLen: [4, 5, 6].includes(parseInt(($("mpSetCodeLen") || {}).value, 10)) ? parseInt($("mpSetCodeLen").value, 10) : 6,
      spec: ["watch", "chat", "join"].includes(($("mpSetSpec") || {}).value) ? $("mpSetSpec").value : "none",
    };
    this.transport = mpTransport();
    this.code = this.genCode(this.settings.codeLen);
    try {
      this.hostHandle = await this.transport.host(this.code, (conn) => this._hostOnConn(conn));
    } catch (e) {
      err.textContent = "部屋を作成できませんでした（" + e.message + "）。通信環境を確認してください。";
      return;
    }
    this.role = "host"; this.phase = "lobby"; this.myId = "host"; this.spectator = false;
    this._installStartHook();
    if (window.MpBattle) MpBattle.install();
    this.members = [{ id: "host", name: this.myName(), ho: 0, ready: false, state: "on", isHost: true, explorerSent: !!this.resumeEntry }];
    this.pending = [];
    if (this.resumeEntry) { this.sessionId = this.resumeEntry.sessionId; this.saveSeq = this.resumeEntry.seq || 0; }
    else { this.sessionId = "sess-" + Date.now().toString(36) + Math.floor(Math.random() * 9999); this.saveSeq = 0; }
    this._conns = new Map();
    this.closeModals();
    this._showLobby();
    this._sysChat("部屋を作成しました。部屋コードは " + this.code + " です。");
    if (window.SoundFX) SoundFX.play("confirm");
  },

  /* ===== ホスト：接続処理 ===== */
  _hostOnConn(conn) {
    conn._joined = false;
    conn.onMessage((msg) => this._hostOnMsg(conn, msg));
    conn.onClose(() => this._hostOnClose(conn));
  },
  _hostSend(id, obj) { const c = this._conns && this._conns.get(id); if (c) c.send(obj); },
  _hostBroadcast(obj) { if (this._conns) for (const c of this._conns.values()) c.send(obj); if (this.role === "host") this._onBroadcast(obj, true); },
  _hostState() {
    return {
      t: "state", phase: this.phase,
      settings: { maxPlayers: this.settings.maxPlayers, entry: this.settings.entry, rule: this.settings.rule, timeLimit: this.settings.timeLimit, ho5: this.settings.ho5, spec: this.settings.spec || "none" },
      members: this.members.map((m) => ({ id: m.id, name: m.name, ho: m.ho, ready: m.ready, state: m.state, isHost: !!m.isHost, portraitOn: !!m.portraitOn, portraitStyle: m.portraitStyle || "silhouette", npcTakeover: !!m.npcTakeover, mpNpcOk: !!m.mpNpcOk, kicked: !!m.kicked, midJoin: !!m.midJoin, spectator: !!m.spectator, explorerSent: !!m.explorerSent })),
      pendingCount: this.pending.length,
      finishedSessions: window.MpFlow ? MpFlow.finishedList() : [],
    };
  },
  _hostPushState() {
    if (this.role === "host" && this._conns) {
      for (const [id, c] of this._conns) { try { c.send(this._hostStateFor(id)); } catch (e) {} }
      this._onBroadcast(this._hostStateFor("host"), true);
    }
    this._renderLobby();
  },
  // 見学の匿名形態（見学だけ／参加移行可）では、見学者の名前を他のゲストへ送らない（ホストは管理のため把握する）
  _specAnon() { return !!this.settings && (this.settings.spec === "watch" || this.settings.spec === "join"); },
  _specLabel(name) { return this._specAnon() ? "見学者" : name; },
  _hostStateFor(viewerId) {
    const st = this._hostState();
    if (this._specAnon() && viewerId !== "host") {
      st.members = st.members.map((m) => (m.spectator && m.id !== viewerId) ? Object.assign({}, m, { name: "見学者" }) : m);
    }
    return st;
  },
  specCount() { return this.members.filter((m) => m.spectator && m.state === "on").length; },
  _hostOnMsg(conn, msg) {
    if (!msg || !msg.t) return;
    if (msg.t === "join") return this._hostJoin(conn, msg);
    const m = this.members.find((x) => x.id === conn.id);
    if (!m) return;
    if (msg.t === "wish") { if (!m.spectator) this._hostWish(m, msg.ho | 0); }
    else if (msg.t === "ready") { if (m.spectator || !m.explorerSent) return; m.ready = !!msg.ready; if (window.SoundFX) SoundFX.play("select"); this._hostPushState(); }
    else if (msg.t === "chat") {
      // 見学者は、見学形態が「チャット可」以上のときだけ書き込める
      if (m.spectator && !(this.settings.spec === "chat" || this.settings.spec === "join")) return;
      this._relayChat(m, String(msg.text || "").slice(0, 500));
    }
    else if (msg.t === "portrait") { m.portraitOn = !!msg.on; m.portraitStyle = msg.style === "default" ? "default" : "silhouette"; this._portraits[m.id] = msg.on ? (msg.data || null) : null; this._applyPortraitToStore(m); this._hostPushState(); }
    else if (msg.t === "explorer") { this._hostExplorer(m, msg.data); }
    else if (msg.t === "specJoin") { this._hostSpecJoinRequest(m); }
    else if (msg.t === "leave") { conn.close(); }
    else { if (window.MpBattle) MpBattle.hostOnMsg(m, msg); if (window.MpFlow) MpFlow.hostOnMsg(m, msg); }
  },
  _hostJoin(conn, msg) {
    const reject = (reason, text) => { try { conn.send({ t: "joinResult", ok: false, reason, text }); } catch (e) {} setTimeout(() => conn.close(), 30); };
    if (msg.ver !== MP_VERSION) return reject("version", "バージョンが異なります。ページを更新して開き直してください。");
    const name = String(msg.name || "").trim().slice(0, 20) || "名無し";
    // 見学としての参加
    if (msg.spectate) {
      if ((this.settings.spec || "none") === "none") return reject("spec", "この部屋は見学できません。");
      if (this.settings.entry === "password" && String(msg.pass || "") !== this.settings.pass) return reject("password", "パスワードが違います。");
      if (this.settings.entry === "approval") {
        const pid = "pend-" + Math.random().toString(36).slice(2, 8);
        conn.id = pid;
        this.pending.push({ id: pid, name, conn, spectate: true });
        conn.send({ t: "pending" });
        if (window.SoundFX) SoundFX.play("select");
        this._renderLobby();
        return;
      }
      this._hostAcceptSpectator(conn, name);
      return;
    }
    // ゲーム進行中の再接続：切断中の同名メンバーがいれば、その枠に復帰する
    if (this.phase === "game" && window.MpBattle) {
      const off = this.members.find((x) => x.state === "off" && x.name === name && !x.spectator);
      if (off) {
        conn.id = off.id; conn._joined = true; off.state = "on";
        this._conns.set(off.id, conn);
        conn.send({ t: "joinResult", ok: true, id: off.id, rejoined: true });
        this._sysChat(name + " さんが再接続しました。");
        MpBattle.onMemberReturn(off);
        if (window.MpFlow) setTimeout(() => MpFlow.forceScene(), 300);
        return;
      }
    }
    // 途中参加：入室方式を問わず、ホストの承認を経てから参加できる
    if (this.phase === "game" && typeof S !== "undefined" && S && Array.isArray(S.party)) {
      if (this.settings.entry === "password" && String(msg.pass || "") !== this.settings.pass) return reject("password", "パスワードが違います。");
      const taken = new Set(this.members.map((x) => x.ho).filter((h) => h > 0));
      const free = S.party.find((c) => !taken.has(c.ho));
      if (!free) return reject("full", "空いているHO枠がありません。");
      const pid = "pend-" + Math.random().toString(36).slice(2, 8);
      conn.id = pid;
      this.pending.push({ id: pid, name, conn, midJoin: true });
      conn.send({ t: "pending" });
      this._sysChat(`${name} さんが途中参加を希望しています。承認するとHO${free.ho}を引き継いで参加します。`);
      if (window.SoundFX) SoundFX.play("select");
      this._hostPushState();
      return;
    }
    const active = this.members.filter((x) => x.state === "on" && !x.spectator).length;
    if (active >= this.settings.maxPlayers) return reject("full", "この部屋は満員です。");
    if (this.settings.entry === "password" && String(msg.pass || "") !== this.settings.pass) return reject("password", "パスワードが違います。");
    if (this.settings.entry === "approval") {
      const pid = "pend-" + Math.random().toString(36).slice(2, 8);
      conn.id = pid;
      this.pending.push({ id: pid, name, conn });
      conn.send({ t: "pending" });
      if (window.SoundFX) SoundFX.play("select");
      this._renderLobby();
      return;
    }
    this._hostAccept(conn, name);
  },
  _hostAcceptMidJoin(conn, name) {
    const taken = new Set(this.members.map((x) => x.ho).filter((h) => h > 0));
    const free = (typeof S !== "undefined" && S && Array.isArray(S.party) ? S.party : []).find((c) => !taken.has(c.ho));
    if (!free) { try { conn.send({ t: "joinResult", ok: false, reason: "full", text: "空いているHO枠がありません。" }); } catch (e) {} setTimeout(() => conn.close(), 30); return; }
    conn.id = "m-" + Math.random().toString(36).slice(2, 9);
    conn._joined = true;
    const m = { id: conn.id, name, ho: free.ho, ready: true, state: "on", isHost: false, midJoin: true, explorerSent: true };
    this.members.push(m);
    this._conns.set(m.id, conn);
    conn.send({ t: "joinResult", ok: true, id: m.id, midJoin: true, ho: free.ho });
    if (window.MpFlow) { conn.send({ t: "finishedSync", list: MpFlow.finishedList() }); conn.send({ t: "lead", id: MpFlow.leadId }); }
    this._sysChat(`${name} さんが途中参加しました（HO${free.ho}を引き継ぎ）。`);
    if (window.SoundFX) SoundFX.play("confirm");
    this._hostPushState();
    if (window.MpFlow) setTimeout(() => MpFlow.forceScene(), 300);
  },
  _hostAcceptSpectator(conn, name) {
    conn.id = "m-" + Math.random().toString(36).slice(2, 9);
    conn._joined = true;
    const m = { id: conn.id, name, ho: 0, ready: true, state: "on", isHost: false, spectator: true, explorerSent: true };
    this.members.push(m);
    this._conns.set(m.id, conn);
    conn.send({ t: "joinResult", ok: true, id: m.id, spectator: true });
    if (window.MpFlow) { conn.send({ t: "finishedSync", list: MpFlow.finishedList() }); conn.send({ t: "lead", id: MpFlow.leadId }); }
    this._sysChat(this._specAnon() ? "見学者が入りました。" : `${name} さんが見学しています。`);
    if (window.SoundFX) SoundFX.play("confirm");
    this._hostPushState();
    if (this.phase === "game" && window.MpFlow) setTimeout(() => MpFlow.forceScene(), 300);
  },
  _hostSpecJoinRequest(m) {
    if (!m.spectator || (this.settings.spec || "none") !== "join") return;
    if (this.pending.some((p) => p.specJoin && p.memberId === m.id)) return;
    const pid = "pend-" + Math.random().toString(36).slice(2, 8);
    this.pending.push({ id: pid, name: m.name, conn: null, specJoin: true, memberId: m.id });
    this._sysChat(`${this._specLabel(m.name)}さんがプレイヤー参加を希望しています。`);
    if (window.SoundFX) SoundFX.play("select");
    this._hostPushState();
  },
  approveSpecJoin(p, ok) {
    const m = this.members.find((x) => x.id === p.memberId);
    if (!m) return;
    if (!ok) { this._hostSend(m.id, { t: "specJoinResult", ok: false }); Mp._sysChat(`${this._specLabel(m.name)}さんの参加希望は見送られました。`); this._hostPushState(); return; }
    if (this.phase === "game") {
      const taken = new Set(this.members.map((x) => x.ho).filter((h) => h > 0));
      const free = (typeof S !== "undefined" && S && Array.isArray(S.party) ? S.party : []).find((c) => !taken.has(c.ho));
      if (!free) { this._hostSend(m.id, { t: "specJoinResult", ok: false }); Mp._sysChat("空いているHO枠がないため、参加できませんでした。"); this._hostPushState(); return; }
      m.spectator = false; m.midJoin = true; m.ho = free.ho; m.ready = true;
      this._hostSend(m.id, { t: "specJoined", ho: free.ho });
      this._sysChat(`${m.name} さんがプレイヤーとして参加しました（HO${free.ho}を引き継ぎ）。`);
      if (window.SoundFX) SoundFX.play("confirm");
      this._hostPushState();
      if (window.MpFlow) setTimeout(() => MpFlow.forceScene(), 300);
      return;
    }
    // ロビー中：通常メンバーになる（HOはこれから希望を出す）
    m.spectator = false; m.ready = false; m.explorerSent = false;
    this._hostSend(m.id, { t: "specJoined", ho: 0 });
    this._sysChat(`${m.name} さんがプレイヤーとして参加しました。`);
    if (window.SoundFX) SoundFX.play("confirm");
    this._hostPushState();
  },
  _hostAccept(conn, name) {
    conn.id = "m-" + Math.random().toString(36).slice(2, 9);
    conn._joined = true;
    const m = { id: conn.id, name, ho: 0, ready: false, state: "on", isHost: false };
    if (this.resumeEntry && Array.isArray(this.resumeEntry.members)) {
      const prev = this.resumeEntry.members.find((x) => x.name === name);
      if (prev) { m.ho = prev.ho; m.explorerSent = true; } // 持ち寄り再開：前回の担当HOを自動で引き継ぐ（探索者はセーブ側にある）
    }
    this.members.push(m);
    this._conns.set(m.id, conn);
    conn.send({ t: "joinResult", ok: true, id: m.id });
    if (window.MpFlow) conn.send({ t: "finishedSync", list: MpFlow.finishedList() });
    this._sysChat(name + " さんが参加しました。");
    if (window.SoundFX) SoundFX.play("confirm");
    this._hostPushState();
  },
  approvePending(pid, ok) {
    const i = this.pending.findIndex((p) => p.id === pid);
    if (i < 0) return;
    const p = this.pending.splice(i, 1)[0];
    if (window.SoundFX) SoundFX.play(ok ? "confirm" : "cancel");
    if (p.specJoin) { this.approveSpecJoin(p, ok); this._renderLobby(); return; }
    if (!ok) {
      if (p.conn) { try { p.conn.send({ t: "joinResult", ok: false, reason: "rejected", text: "ホストに承認されませんでした。" }); } catch (e) {} setTimeout(() => p.conn.close(), 30); }
      this._hostPushState();
      return;
    }
    if (p.midJoin) this._hostAcceptMidJoin(p.conn, p.name);
    else if (p.spectate) this._hostAcceptSpectator(p.conn, p.name);
    else this._hostAccept(p.conn, p.name);
  },
  _hostWish(m, ho) {
    if (ho < 0 || ho > this.hoCount()) return;
    if (ho === 0) { m.ho = 0; this._hostPushState(); return; }
    const holder = this.members.find((x) => x.id !== m.id && x.state === "on" && x.ho === ho);
    if (!holder) { m.ho = ho; this._hostPushState(); return; }
    // ダイスバトル：1D100・低い方が勝ち、同点は振り直し
    let a, b, rounds = [];
    do { a = 1 + Math.floor(Math.random() * 100); b = 1 + Math.floor(Math.random() * 100); rounds.push([a, b]); } while (a === b);
    const challengerWins = a < b;
    const winner = challengerWins ? m : holder, loser = challengerWins ? holder : m;
    winner.ho = ho; loser.ho = 0;
    const text = `HO${ho}の希望が被りました。ダイスバトル：${m.name} ${a} ／ ${holder.name} ${b} → ${winner.name} さんがHO${ho}に決定。${loser.name} さんは別のHOを選んでください。`;
    this._diceLog.push(text);
    this._hostBroadcast({ t: "dice", text });
    this._sysChat(text);
    if (window.SoundFX) SoundFX.play("special");
    this._hostPushState();
  },
  _hostOnClose(conn) {
    const pi = this.pending.findIndex((p) => p.conn === conn);
    if (pi >= 0) { this.pending.splice(pi, 1); this._renderLobby(); return; }
    const m = this.members.find((x) => x.id === conn.id);
    if (!m) return;
    this._conns.delete(m.id);
    if (m.spectator) {
      // 見学者は状態を持たないので、そのまま名簿から外す
      this.members = this.members.filter((x) => x.id !== m.id);
      this._sysChat(m.kicked ? `${this._specLabel(m.name)}さんが切断されました。` : `${this._specLabel(m.name)}さん（見学）が退出しました。`);
      this._hostPushState();
      return;
    }
    if (this.phase === "game" && window.MpBattle) {
      // ゲーム中はメンバーを残し、NPC引き継ぎに切り替える
      m.state = "off";
      MpBattle.hostMemberGone(m);
      this._hostPushState();
      return;
    }
    this.members = this.members.filter((x) => x.id !== m.id);
    this._sysChat(m.kicked ? m.name + " さんが切断されました。" : m.name + " さんが退出しました。");
    if (window.SoundFX) SoundFX.play("cancel");
    this._hostPushState();
  },

  /* ===== 通報・退出（ホスト） ===== */
  kickMember(id) {
    if (this.role !== "host") return;
    const m = this.members.find((x) => x.id === id);
    if (!m || m.isHost || m.state !== "on") return;
    if (!confirm(`「${this.displayName(m) || m.name}」を通報して退出させますか？`)) return;
    if (window.SoundFX) SoundFX.play("cancel");
    m.kicked = true;
    this._hostSend(id, { t: "kicked" });
    setTimeout(() => { const c = this._conns && this._conns.get(id); if (c) { try { c.close(); } catch (e) {} } }, 250);
  },
  kickSelected() {
    const sel = $("mpKickSel"); if (sel && sel.value) this.kickMember(sel.value);
  },
  kickedBack() {
    const km = $("mpKickedModal"); if (km) km.style.display = "none";
    this._kicked = false;
    if (this.guestConn) { try { this.guestConn.close(); } catch (e) {} }
    this._backToTitle();
  },

  /* ===== ゲスト：参加 ===== */
  async joinRoom() {
    const nameEl = $("mpMyName");
    if (nameEl && nameEl.value.trim()) { const p = this.prefs(); p.name = nameEl.value.trim(); MpPrefs.save(p); }
    const err = $("mpJoinErr"); err.textContent = "";
    const code = ($("mpJoinCode").value || "").trim().toUpperCase();
    if (!code) { err.textContent = "部屋コードを入力してください。"; return; }
    this.transport = mpTransport();
    let conn;
    try { conn = await this.transport.join(code); }
    catch (e) { err.textContent = "部屋に接続できませんでした（" + e.message + "）。部屋コードと通信環境を確認してください。"; return; }
    this.role = "guest"; this.code = code; this.guestConn = conn;
    conn.onMessage((msg) => this._guestOnMsg(msg));
    conn.onClose(() => this._guestDisconnected());
    $("mpJoinBtn").disabled = true;
    conn.send({ t: "join", name: this.myName(), ver: MP_VERSION, pass: ($("mpJoinPass").value || "").trim(), spectate: !!($("mpJoinSpec") && $("mpJoinSpec").checked) });
    this._joinTimer = setTimeout(() => { if (this._joinResolve) { this._joinResolve(false, "timeout", "ホストから応答がありませんでした。"); } }, 20000);
  },
  _guestOnMsg(msg) {
    if (!msg || !msg.t) return;
    if (msg.t === "kicked") {
      // 通報・退出された本人には「切断されました」だけを見せる
      this._kicked = true;
      this.closeModals();
      const km = $("mpKickedModal"); if (km) km.style.display = "flex";
      if (window.SoundFX) SoundFX.play("cancel");
      return;
    }
    if (msg.t === "pending") { $("mpJoinWait").style.display = ""; if (window.SoundFX) SoundFX.play("select"); return; }
    if (msg.t === "specJoined") {
      this.spectator = false;
      if (window.SoundFX) SoundFX.play("confirm");
      if (msg.ho > 0) {
        this.phase = "game";
        for (const id of ["mpLobby", "titleCard", "setup"]) { const el = $(id); if (el) el.classList.add("hidden"); }
        const w = $("mpWait"); if (w) w.classList.remove("hidden");
        const wm = $("mpWaitMsg"); if (wm) wm.textContent = `プレイヤーとして参加しました。HO${msg.ho} を引き継いで操作します（ステータスは変更できません）。`;
      } else {
        this.phase = "lobby";
        this._showLobby();
      }
      return;
    }
    if (msg.t === "specJoinResult") { if (window.SoundFX) SoundFX.play("cancel"); return; }
    if (msg.t === "joinResult") {
      clearTimeout(this._joinTimer);
      $("mpJoinBtn").disabled = false;
      if (msg.ok) {
        this.myId = msg.id;
        if (window.MpBattle) MpBattle.install();
        this.closeModals();
        if (msg.spectator) {
          this.spectator = true;
          this.phase = "lobby";
          this._showLobby();
        } else if (msg.midJoin) {
          this.phase = "game";
          for (const id of ["titleCard", "setup"]) { const el = $(id); if (el) el.classList.add("hidden"); }
          const w = $("mpWait"); if (w) w.classList.remove("hidden");
          const wm = $("mpWaitMsg"); if (wm) wm.textContent = `途中参加しました。HO${msg.ho} を引き継いで操作します（ステータスは変更できません）。ホストの進行に同期しています。`;
          $("mpChatFab").style.display = "";
          if (window.MpFlow) MpFlow.renderFlowPanel();
        } else {
          this.phase = "lobby";
          this._showLobby();
        }
        if (window.SoundFX) SoundFX.play("confirm");
      } else {
        $("mpJoinWait").style.display = "none";
        $("mpJoinErr").textContent = msg.text || "参加できませんでした。";
        if (window.SoundFX) SoundFX.play("cancel");
      }
      return;
    }
    this._onBroadcast(msg, false);
  },
  _guestDisconnected() {
    if (this._kicked) return; // 退出させられた場合は「切断されました」表示だけにする
    if (this._intentionalClose) { this._intentionalClose = false; return; }
    if (this.phase === "none") return;
    this.phase = "none";
    alert("ホストとの接続が切れました。タイトル画面に戻ります。");
    this._backToTitle();
  },

  /* ===== 共通：ホスト配信の反映 ===== */
  _onBroadcast(msg, isHostLocal) {
    if (msg.t === "state") {
      this.members = msg.members;
      if (!this.settings) this.settings = {};
      Object.assign(this.settings, msg.settings || {});
      this.phase = msg.phase;
      if (window.MpFlow && msg.finishedSessions) MpFlow.mergeFinished(msg.finishedSessions);
      if (this.spectator && msg.phase === "game") {
        // 見学中に対象のゲームが進行していたら、待機画面へ移って場面同期に乗る
        const l = $("mpLobby"); if (l) l.classList.add("hidden");
        const w = $("mpWait"); if (w) { w.classList.remove("hidden"); const wm = $("mpWaitMsg"); if (wm) wm.textContent = "見学中です。ホストの進行に同期しています。"; }
      }
      this._applySpecChatGate();
      this._renderLobby();
    } else if (msg.t === "chat") {
      this._addChat(msg);
    } else if (msg.t === "dice") {
      this._wishMsg(msg.text);
    } else if (window.MpBattle && MpBattle.onBroadcast(msg)) {
      // 戦闘同期メッセージは MpBattle が処理した
    } else if (window.MpFlow && MpFlow.onBroadcast(msg)) {
      // 物語・作戦タイム同期メッセージは MpFlow が処理した
    } else if (msg.t === "start") {
      this.phase = "game";
      const l = $("mpLobby"); if (l) l.classList.add("hidden");
      const w = $("mpWait"); if (w) w.classList.remove("hidden");
      if (window.SoundFX) SoundFX.play("confirm");
    }
  },

  /* ===== ロビー表示 ===== */
  _showLobby() {
    for (const id of ["titleCard", "setup", "game"]) { const el = $(id); if (el) el.classList.add("hidden"); }
    $("mpLobby").classList.remove("hidden");
    $("mpChatFab").style.display = "";
    this._renderLobby();
  },
  _backToTitle() {
    for (const id of ["mpLobby", "mpWait"]) { const el = $(id); if (el) el.classList.add("hidden"); }
    const eb = $("mpExplorerBar"); if (eb) eb.style.display = "none";
    this._explorerOpen = false;
    $("mpChatFab").style.display = "none";
    this.toggleChat(false);
    const t = $("titleCard"); if (t) t.classList.remove("hidden");
    this.role = null; this.phase = "none"; this.members = []; this.pending = [];
    this.spectator = false; this._explorers = {};
  },
  _renderLobby() {
    if (this.phase !== "lobby" || !$("mpLobby") || $("mpLobby").classList.contains("hidden")) { if (this.role === "host") this._renderMembersOnly(); return; }
    $("mpRoomCode").textContent = this.code || "";
    const s = this.settings || {};
    const entryName = { free: "自由参加", approval: "認証型", password: "パスワード式" }[s.entry] || s.entry;
    const specName = { none: "見学不可", watch: "見学だけ", chat: "見学＋チャット可", join: "見学から参加も可" }[s.spec || "none"];
    const sc = this.specCount();
    $("mpRoomInfo").textContent = `定員 ${s.maxPlayers}人 ／ 入室方式：${entryName} ／ 決定方法：${s.rule === "host" ? "ホスト承認" : "多数決"} ／ 入力制限時間：${s.timeLimit}秒${s.ho5 ? " ／ HO5モード" : ""} ／ ${specName}${sc ? ` ／ 👁 ${sc}` : ""} ／ バージョン ${MP_VERSION}`;
    // 参加リクエスト（ホストのみ）
    const pw = $("mpPendingWrap");
    if (this.role === "host" && this.pending.length) {
      pw.style.display = "";
      $("mpPendingList").innerHTML = this.pending.map((p) => `<div class="mpMember"><span class="mpdot wait"></span>${p.name} さん${p.specJoin ? "（見学→参加）" : p.spectate ? "（見学）" : p.midJoin ? "（途中参加）" : ""}が参加を希望しています <button type="button" onclick="Mp.approvePending('${p.id}',true)">承認</button> <button class="sub" type="button" onclick="Mp.approvePending('${p.id}',false)">拒否</button></div>`).join("");
    } else pw.style.display = "none";
    this._renderMembersOnly();
    const me = this.me();
    const isSpec = !!(me && me.spectator);
    // 見学者は希望HO・探索者・準備完了を操作しない
    $("mpWishWrap").style.display = isSpec ? "none" : "";
    $("mpExplorerWrap").style.display = isSpec ? "none" : "";
    $("mpSpecJoinBtn").style.display = isSpec && s.spec === "join" ? "" : "none";
    // 希望HOボタン
    const btns = [];
    for (let h = 1; h <= this.hoCount(); h++) {
      const holder = this.members.find((x) => x.ho === h && x.state === "on" && !x.spectator);
      const label = holder ? (holder.id === this.myId ? `HO${h}（あなた）` : `HO${h}（${holder.name}）`) : `HO${h}`;
      btns.push(`<button type="button" class="mpWishBtn${me && me.ho === h ? " sel" : ""}" onclick="Mp.wish(${h})">${label}</button>`);
    }
    btns.push(`<button type="button" class="mpWishBtn${me && me.ho === 0 ? " sel" : ""}" onclick="Mp.wish(0)">未定に戻す</button>`);
    $("mpWishBtns").innerHTML = btns.join("");
    // 探索者の送信状態
    const es = $("mpExplorerState");
    if (es && me) es.textContent = me.explorerSent ? "送信済み（作り直して再送信もできます）" : (me.ho ? "未送信" : "HOが決まると用意できます");
    const eb = $("mpExplorerBtn");
    if (eb) eb.disabled = !me || !me.ho;
    // 準備完了・開始ボタン
    const rb = $("mpReadyBtn");
    rb.style.display = isSpec ? "none" : "";
    if (me) { rb.textContent = me.ready ? "準備完了を取り消す" : "準備完了にする"; }
    const sb = $("mpStartBtn");
    if (this.role === "host") {
      sb.style.display = "";
      const allReady = this.members.filter((x) => x.state === "on" && !x.spectator).every((x) => x.ready);
      sb.disabled = !allReady;
      $("mpLobbyMsg").textContent = allReady ? "全員の準備が完了しました。ゲームを開始できます。" : "全員が「準備完了」になると開始できます（探索者の送信が必要です）。";
    } else {
      sb.style.display = "none";
      $("mpLobbyMsg").textContent = isSpec ? "見学中です。ホストの開始を待っています。" : me && me.ready ? "準備完了。ホストの開始を待っています。" : "希望HOを選び、探索者を送信してから準備完了を押してください。";
    }
    this._maybeSendPortrait();
  },
  _renderMembersOnly() {
    const el = $("mpMemberList"); if (!el) return;
    // 匿名形態では、他人の見学者を一覧に出さない（人数は 👁 表示で伝える）。ホストは管理のため全員見える
    const anonSpec = this._specAnon();
    const visible = this.members.filter((m) => {
      if (!m.spectator) return true;
      if (this.role === "host" || !anonSpec) return true;
      return m.id === this.myId;
    });
    el.innerHTML = visible.map((m) => {
      const dot = m.state === "on" ? "on" : "off";
      const stateText = m.spectator ? (m.state === "on" ? "見学中" : "切断") : (m.state === "on" ? "接続中" : "切断");
      const kick = this.role === "host" && !m.isHost && m.state === "on" ? ` <button type="button" class="sub" onclick="Mp.kickMember('${m.id}')">通報・退出</button>` : "";
      const exText = !m.spectator && m.ho ? ` ／ 探索者：${m.explorerSent ? "送信済み" : "未送信"}` : "";
      return `<div class="mpMember${m.ready ? " ready" : ""}"><span class="mpdot ${dot}"></span><b>${m.spectator ? m.name : (this.displayName(m) || m.name)}</b>${m.isHost ? "（ホスト）" : ""}${m.spectator ? "（見学）" : ""} <span class="small">${stateText}${m.ready && !m.spectator ? " ／ 準備完了" : ""}${m.spectator ? "" : (m.ho ? ` ／ HO${m.ho}担当` : " ／ HO未定")}${exText}</span>${kick}</div>`;
    }).join("") || "<p class='small'>メンバーがいません。</p>";
  },
  // 立ち絵の任意送信：希望HOが決まったら、設定がオンのときだけ自分の立ち絵をホストへ送る（送らない場合の表示スタイルも一緒に送る）
  _maybeSendPortrait() {
    if (this.role !== "guest" || !this.guestConn) return;
    const me = this.me(); if (!me || !me.ho) return;
    const on = !!this.prefs().sendPortrait;
    const style = this.prefs().portraitStyle === "default" ? "default" : "silhouette";
    let data = null;
    if (on && window.Portraits && Portraits.store && Portraits.store.byHo) data = Portraits.store.byHo[me.ho] || null;
    const key = me.ho + "|" + on + "|" + style + "|" + (data && data.normal ? data.normal.length : 0);
    if (key === this._portraitSent) return;
    this._portraitSent = key;
    try { this.guestConn.send({ t: "portrait", on: on && !!data, data: on ? data : null, style }); } catch (e) {}
  },
  _wishMsg(text) { const el = $("mpWishMsg"); if (el) el.textContent = text; },

  /* ===== 探索者の用意（各自の端末で作成・読み込み→ホストへ送信） ===== */
  openExplorer() {
    const me = this.me(); if (!me || !me.ho || me.spectator) return;
    if (window.SoundFX) SoundFX.play("select");
    this._explorerOpen = true;
    const l = $("mpLobby"); if (l) l.classList.add("hidden");
    const t = $("titleCard"); if (t) t.classList.add("hidden");
    const s = $("setup"); if (s) s.classList.remove("hidden");
    try { window.selHO = me.ho; } catch (e) {}
    const h5 = $("ho5Chk"); if (h5) { h5.checked = !!(this.settings && this.settings.ho5); h5.disabled = true; }
    if (typeof drawHOs === "function") drawHOs();
    if (typeof updatePresetLoadBtn === "function") updatePresetLoadBtn();
    if (typeof updateNpcPresetLoadBtn === "function") updateNpcPresetLoadBtn();
    // 開始ボタンとタイトルへ戻るボタンはMPバーの操作に置き換える
    for (const id of ["startBtn", "setupBackBtn"]) { const el = $(id); if (el) el.style.display = "none"; }
    if (this.role === "guest") {
      // ゲストはゲーム設定（特殊/パッシブ等）とNPC設定を触らない
      for (const id of ["specialChk", "passiveChk", "funChk", "refundSel", "npcPolMode"]) { const el = $(id); if (el) el.disabled = true; }
      const nb = $("npcCustomBox"); if (nb) nb.style.display = "none";
    }
    const bar = $("mpExplorerBar"); if (bar) bar.style.display = "";
    const bt = $("mpExplorerBarText"); if (bt) bt.textContent = `マルチプレイ：HO${me.ho} の探索者を、この端末で作成・読み込みしてください（シート読み込み・プリセットも使えます）。できたら「ホストに送信」を押してください。`;
  },
  closeExplorer() {
    if (!this._explorerOpen) return;
    this._explorerOpen = false;
    const bar = $("mpExplorerBar"); if (bar) bar.style.display = "none";
    for (const id of ["startBtn", "setupBackBtn"]) { const el = $(id); if (el) el.style.display = ""; }
    const h5 = $("ho5Chk"); if (h5) h5.disabled = false;
    if (this.role === "guest") {
      for (const id of ["specialChk", "passiveChk", "funChk", "refundSel", "npcPolMode"]) { const el = $(id); if (el) el.disabled = false; }
      const nb = $("npcCustomBox"); if (nb) nb.style.display = "";
    }
    const s = $("setup"); if (s) s.classList.add("hidden");
    if (window.SoundFX) SoundFX.play("cancel");
    this._showLobby();
  },
  buildExplorerFromForm() {
    const me = this.me(); if (!me || !me.ho) return null;
    const ho = me.ho;
    if (typeof HOS === "undefined" || !HOS.some((h) => h.id === ho)) return null;
    const modeEl = document.querySelector('input[name="mode"]:checked');
    const mode = modeEl ? modeEl.value : "continue";
    const stats = {};
    if (mode === "continue") {
      for (const s of STATS) stats[s] = clamp(+($("st_" + s) || {}).value || 10, 3, 20);
    } else if (mode === "simple") {
      let used = 0;
      for (const s of STATS) { stats[s] = clamp(+($("sp_" + s) || {}).value || 11, 8, 18); used += stats[s] - 11; }
      if (used > 12) { alert("配分が12点を超えています（現在+" + used + "）。減らしてください。"); return null; }
    } else {
      Object.assign(stats, genPlayerRandom());
    }
    const slots = [1, 2, 3].map((i) => ($("slot" + i) || {}).value || "");
    const hasWeapon = ho !== 5 && slots[0] === "weapon";
    const unarmedSelVal = ($("unarmedSel") || {}).value || "punch";
    const unarmedKey = { punch: "fist", kick: "kick", head: "headbutt" }[unarmedSelVal] || "fist";
    const cxw = typeof readCustomSkills === "function" ? readCustomSkills() : { weapons: {}, katana: null };
    const data = {
      name: (($("pName") || {}).value || "").trim() || "名無しの探索者",
      job: (($("pJob") || {}).value || "").trim(),
      stats,
      aid: mode === "continue" ? clamp(+($("st_AID") || {}).value || 30, 5, 99) : 55,
      med: mode === "continue" ? clamp(+($("st_MED") || {}).value || 5, 5, 99) : 30,
      combat: { punch: +($("cs_PUNCH") || {}).value || 50, kick: +($("cs_KICK") || {}).value || 25, head: +($("cs_HEAD") || {}).value || 10, martial: +($("cs_MA") || {}).value || 1, club: +($("cs_CLUB") || {}).value || 25 },
      weaponKey: hasWeapon ? (($("weaponSel") || {}).value || "knife") : unarmedKey,
      unarmed: unarmedSelVal,
      armorVal: slots.filter((x) => x === "clothes").length,
      kitCount: slots.filter((x) => x === "kit").length,
      customWeapons: cxw.weapons || {},
      katanaRate: hasWeapon && (($("weaponSel") || {}).value === "bokuto") && cxw.katana ? cxw.katana.val : null,
      persona: null,
    };
    const pm = document.querySelector('input[name="personaMode"]:checked');
    if (pm && pm.value === "custom" && ($("customPersona") || {}).value && $("customPersona").value.trim()) data.persona = $("customPersona").value.trim();
    // 立ち絵は探索者データに付随するが、送信可否の設定に従う
    if (this.prefs().sendPortrait && window.Portraits && Portraits.store && Portraits.store.byHo && Portraits.store.byHo[ho]) data.portraits = Portraits.store.byHo[ho];
    return data;
  },
  submitExplorerFromForm() {
    const data = this.buildExplorerFromForm();
    if (!data) return;
    this.submitExplorer(data);
    this.closeExplorer();
  },
  submitExplorer(data) {
    const me = this.me(); if (!me || !me.ho || !data) return;
    if (window.SoundFX) SoundFX.play("confirm");
    if (this.role === "host") this._hostExplorer(me, data);
    else if (this.guestConn) { this.guestConn.send({ t: "explorer", data }); me.explorerSent = true; this._renderLobby(); }
  },
  _hostExplorer(m, data) {
    if (!m || !m.ho || !data) return;
    this._explorers[m.id] = this._sanitizeExplorer(m.ho, data);
    m.explorerSent = true;
    if (data.portraits) { this._portraits[m.id] = data.portraits; m.portraitOn = true; }
    this._applyPortraitToStore(m);
    this._sysChat(`${m.name}（HO${m.ho}）さんが探索者を送信しました。`);
    if (window.SoundFX) SoundFX.play("confirm");
    this._hostPushState();
  },
  _sanitizeExplorer(ho, data) {
    const num = (v, lo, hi, dft) => { const n = +v; return isNaN(n) ? dft : Math.max(lo, Math.min(hi, Math.round(n))); };
    const stats = {};
    for (const s of ["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"]) stats[s] = num(data.stats && data.stats[s], 3, 20, 10);
    const combat = {};
    for (const k of ["punch", "kick", "head", "martial", "club"]) combat[k] = num(data.combat && data.combat[k], 1, 99, { punch: 50, kick: 25, head: 10, martial: 1, club: 25 }[k]);
    const customWeapons = {};
    if (data.customWeapons) for (const k of Object.keys(data.customWeapons).slice(0, 3)) { const w = data.customWeapons[k]; if (w && w.name) customWeapons[k] = { name: String(w.name).slice(0, 30), dmg: String(w.dmg || "1D4"), rate: num(w.rate, 1, 99, 50), custom: true, useDb: !!w.useDb }; }
    let weaponKey = String(data.weaponKey || "fist");
    if (!WEAPONS[weaponKey] && !customWeapons[weaponKey]) weaponKey = "fist";
    if (ho === 5) weaponKey = "fist";
    return {
      name: String(data.name || "").trim().slice(0, 40) || "名無しの探索者",
      job: String(data.job || "").slice(0, 40),
      gender: data.gender ? String(data.gender).slice(0, 20) : null,
      stats, combat, weaponKey,
      unarmed: ["punch", "kick", "head"].includes(data.unarmed) ? data.unarmed : "punch",
      aid: num(data.aid, 5, 99, 55), med: num(data.med, 5, 99, 30),
      armorVal: num(data.armorVal, 0, 3, 0), kitCount: num(data.kitCount, 0, 3, 0),
      persona: data.persona ? String(data.persona).slice(0, 30) : null,
      customWeapons, katanaRate: data.katanaRate ? num(data.katanaRate, 1, 99, 50) : null,
      portraits: data.portraits || null,
    };
  },
  // ホスト自身の画面でも、参加者の立ち絵設定（送信/シルエット/デフォルト）が反映されるようにする
  _applyPortraitToStore(m) {
    if (this.role !== "host" || !m || !m.ho || !window.Portraits || !Portraits.store) return;
    const data = this._portraits[m.id];
    if (m.portraitOn && data) Portraits.store.byHo[m.ho] = data;
    else if ((m.portraitStyle || "silhouette") === "default") delete Portraits.store.byHo[m.ho];
    else { const sil = Portraits.srcFor ? Portraits.srcFor({ ho: 99, isPlayer: true }, "normal") : null; if (sil) Portraits.store.byHo[m.ho] = { normal: sil }; }
  },
  // ゲーム開始直後（ベース側の開始処理の後）に、送信された探索者を各HOへ反映する
  applyExplorers() {
    if (this.role !== "host" || typeof S === "undefined" || !S || !S.party) return;
    for (const m of this.members) {
      if (m.spectator || !m.ho) continue;
      const ex = this._explorers[m.id];
      const portraits = (ex && ex.portraits) || (m.portraitOn ? this._portraits[m.id] : null);
      if (portraits) { S.portraits[m.ho] = portraits; if (window.Portraits && Portraits.store) Portraits.store.byHo[m.ho] = portraits; }
      if (!ex || m.isHost) continue; // ホスト自身の能力値はセットアップ画面の入力で作られたものを使う
      const c = S.party.find((x) => x.ho === m.ho);
      if (!c) continue;
      for (const k of Object.keys(ex.customWeapons || {})) WEAPONS[k] = ex.customWeapons[k];
      const nc = makeChar(HOS.find((h) => h.id === m.ho), false, ex.stats, ex.name, ex.job, ex.weaponKey, ex.combat);
      if (ex.weaponKey === "bokuto" && ex.katanaRate) nc.weapon = Object.assign({}, nc.weapon, { rate: ex.katanaRate });
      nc.unarmed = ex.unarmed; nc.aid = ex.aid; nc.med = ex.med; nc.armorVal = ex.armorVal;
      if (ex.persona) nc.persona = ex.persona;
      if (ex.gender) nc.gender = ex.gender;
      for (const k of ["name", "job", "gender", "stats", "weapon", "weaponKey", "unarmed", "combat", "baseHP", "baseMP", "san", "luck", "hpMax", "hp", "spMax", "sp", "aid", "med", "armorVal", "persona", "fight"]) if (nc[k] !== undefined) c[k] = nc[k];
      if (ex.kitCount) S.inv.kit = (S.inv.kit || 0) + ex.kitCount;
    }
  },
  _installStartHook() {
    if (this._startHooked) return;
    const btn = $("startBtn"); if (!btn) return;
    this._startHooked = true;
    btn.addEventListener("click", () => { if (Mp.role === "host" && Mp.phase === "game") Mp.applyExplorers(); });
  },

  wish(ho) {
    const me0 = this.me(); if (me0 && me0.spectator) return;
    if (window.SoundFX) SoundFX.play("select");
    if (this.role === "host") { const me = this.me(); if (me) this._hostWish(me, ho); }
    else if (this.guestConn) this.guestConn.send({ t: "wish", ho });
  },
  toggleReady() {
    const me = this.me(); if (!me || me.spectator) return;
    if (!me.ready && !me.explorerSent) {
      // 探索者の送信が済むまでは準備完了にできない
      const lm = $("mpLobbyMsg"); if (lm) lm.textContent = "先に探索者を送信してください（「探索者を作成・読み込む」から送信できます）。";
      if (window.SoundFX) SoundFX.play("cancel");
      return;
    }
    if (window.SoundFX) SoundFX.play("confirm");
    if (this.role === "host") { me.ready = !me.ready; this._hostPushState(); }
    else if (this.guestConn) this.guestConn.send({ t: "ready", ready: !me.ready });
  },
  startGame() {
    if (this.role !== "host") return;
    const allReady = this.members.filter((x) => x.state === "on" && !x.spectator).every((x) => x.ready);
    if (!allReady) return;
    this.phase = "game";
    if (window.SoundFX) SoundFX.play("confirm");
    this._hostBroadcast({ t: "start" });
    const l = $("mpLobby"); if (l) l.classList.add("hidden");
    if (this.resumeEntry && window.MpFlow) { MpFlow.hostLoadResume(); return; }
    // ホストは従来のセットアップ画面へ進む
    const nb = $("newGameBtn"); if (nb) nb.click();
  },
  askLeave() {
    if (this.role === "host") { if (!confirm("部屋を解散しますか？参加者全員が退出します。")) return; }
    else if (!confirm("部屋から退出しますか？")) return;
    this.leave();
  },
  leave() {
    this._intentionalClose = true;
    if (window.SoundFX) SoundFX.play("cancel");
    if (this.role === "guest" && this.guestConn) { try { this.guestConn.send({ t: "leave" }); } catch (e) {} try { this.guestConn.close(); } catch (e) {} }
    if (this.role === "host" && this.hostHandle) { try { this.hostHandle.close(); } catch (e) {} if (this._conns) for (const c of this._conns.values()) { try { c.close(); } catch (e) {} } }
    this._backToTitle();
  },
  copyInvite() {
    const url = location.href.split("#")[0] + "#mpjoin=" + this.code;
    const done = () => { $("mpCopyMsg").textContent = "コピーしました： " + url; };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, done);
    else done();
  },

  /* ===== チャット ===== */
  toggleChat(open) {
    this.chatOpen = open === undefined ? !this.chatOpen : !!open;
    $("mpChatPanel").style.display = this.chatOpen ? "flex" : "none";
    if (this.chatOpen) { $("mpChatBadge").style.display = "none"; const sc = $("mpChatLog"); if (sc) sc.scrollTop = sc.scrollHeight; }
  },
  setChatSound(on) { const p = this.prefs(); p.chatSound = !!on; MpPrefs.save(p); if (on) MpChatSound.play(); },
  // 見学形態が「見学だけ」の見学者はチャットに書き込めない
  specChatAllowed() {
    if (!this.spectator) return true;
    const s = (this.settings && this.settings.spec) || "none";
    return s === "chat" || s === "join";
  },
  _applySpecChatGate() {
    const ok = this.specChatAllowed();
    const inp = $("mpChatInput"); if (inp) { inp.disabled = !ok; if (!ok) inp.placeholder = "見学中はチャットに書き込めません"; else inp.placeholder = "メッセージ"; }
  },
  requestSpecJoin() {
    if (!this.spectator) return;
    if (window.SoundFX) SoundFX.play("select");
    if (this.role === "guest" && this.guestConn) this.guestConn.send({ t: "specJoin" });
  },
  sendChat() {
    if (!this.specChatAllowed()) return;
    const inp = $("mpChatInput"); const text = (inp.value || "").trim(); if (!text) return;
    inp.value = "";
    const me = this.me();
    const mine = { t: "chat", from: this.myId, name: this.myName(), ho: me ? me.ho : 0, text, ts: Date.now() };
    if (this.role === "host") this._relayChat(me || { name: this.myName(), ho: 0 }, text);
    else if (this.guestConn) this.guestConn.send({ t: "chat", text });
  },
  _relayChat(fromMember, text) {
    // 匿名形態の見学者の発言は「見学者」名義にする（チャット可形態では名前を表示する）
    const anonSpec = fromMember.spectator && !(this.settings && this.settings.spec === "chat");
    const msg = { t: "chat", from: fromMember.id || "host", name: anonSpec ? "見学者" : (fromMember.name || this.myName()), ho: fromMember.spectator ? 0 : (fromMember.ho || 0), text, ts: Date.now() };
    this._hostBroadcast(msg);
  },
  _sysChat(text) {
    const msg = { t: "chat", from: "sys", name: "", ho: 0, text, ts: Date.now(), sys: true };
    if (this.role === "host") this._hostBroadcast(msg); else this._addChat(msg);
  },
  _addChat(msg) {
    this.chat.push(msg);
    const log = $("mpChatLog");
    if (log) {
      const div = document.createElement("div");
      if (msg.sys) { div.className = "sys"; div.textContent = msg.text; }
      else {
        if (msg.from === this.myId) div.className = "me";
        const who = msg.name + (msg.ho ? `（HO${msg.ho}）` : "");
        div.textContent = who + "： " + msg.text;
      }
      log.appendChild(div);
      log.scrollTop = log.scrollHeight;
    }
    if (!msg.sys && msg.from !== this.myId) {
      if (this.chatOpen) MpChatSound.play();
      else { MpChatSound.play(); const b = $("mpChatBadge"); if (b) b.style.display = ""; }
    }
  },
  exportChat(kind) {
    if (!this.chat.length) { alert("チャットがまだありません。"); return; }
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let content, mime, ext;
    if (kind === "html") {
      const rows = this.chat.map((m) => {
        const time = new Date(m.ts).toLocaleString();
        return m.sys ? `<p style="color:#888">[${time}] ${esc(m.text)}</p>` : `<p>[${time}] <b>${esc(m.name)}${m.ho ? `（HO${m.ho}）` : ""}</b>： ${esc(m.text)}</p>`;
      }).join("\n");
      content = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>チャットログ（部屋 ${this.code || ""}）</title></head><body><h1>Weak heart, Strong will マルチプレイ・チャットログ</h1>${rows}</body></html>`;
      mime = "text/html"; ext = "html";
    } else {
      content = this.chat.map((m) => {
        const time = new Date(m.ts).toLocaleString();
        return m.sys ? `[${time}] ${m.text}` : `[${time}] ${m.name}${m.ho ? `（HO${m.ho}）` : ""}： ${m.text}`;
      }).join("\n");
      mime = "text/plain"; ext = "txt";
    }
    const blob = new Blob([content], { type: mime + ";charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "wh-chat-" + (this.code || "room") + "." + ext;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    if (window.SoundFX) SoundFX.play("confirm");
  },
};
window.Mp = Mp;

/* 招待リンク（#mpjoin=CODE）で開かれたら参加モーダルを出す */
window.addEventListener("load", () => {
  const chk = $("mpChatSoundChk"); if (chk) chk.checked = !!MpPrefs.load().chatSound;
  const m = (location.hash || "").match(/mpjoin=([A-Za-z0-9]+)/);
  if (m) Mp.openJoin(m[1].toUpperCase());
});
/* ============================================================
   SECTION 19B: MULTIPLAYER BATTLE SYNC （戦闘同期／Phase 2）
   - ホストが本物のゲームを進行し、状態スナップショットを全員へ配る。
   - ゲストのキャラのターンは、ホストが入力を待つ（runQueue の分岐）。
   - ゲストは受け取った状態で同じ戦闘画面を描画し、自分のターンだけ入力して送る。
   ============================================================ */
const MpBattle = {
  installed: false, hostActive: false, guestActive: false,
  awaiting: null, guestTurn: false, myHo: 0, deadline: 0, pausedShown: false,
  npcFlags: {}, _executing: false, _snapTO: null, _lastHash: "", _barInt: null,
  prop: null, _bgmCache: null, _guestBgm: null, _guestBgmScene: null,

  install() {
    if (this.installed) return;
    this.installed = true;
    const sb = startBattle;
    startBattle = (idx) => { sb(idx); if (Mp.role === "host" && Mp.phase === "game") { this.hostActive = true; this.myHo = (S.party.find((c) => c.isPlayer) || {}).ho || 0; this.broadcastBattleStart(); } };
    const rd = render;
    render = function () { rd(); MpBattle.onRender(); };
    if (window.Bgm) {
      const bp = Bgm.play.bind(Bgm);
      Bgm.play = async (id, force) => { const r = await bp(id, force); MpBattle.onBgm(id); return r; };
      const bf = Bgm.forBattle.bind(Bgm);
      Bgm.forBattle = (idx) => { const r = bf(idx); MpBattle.onBgm(Bgm.current()); return r; };
    }
    const oc = openConsult;
    openConsult = (reason) => { oc(reason); MpBattle.applyConsultPermissions(); };
    if (typeof coverSelChange === "function") {
      const orig = coverSelChange;
      coverSelChange = (ho, val) => {
        if (Mp.role === "guest") { if (ho === MpBattle.myHo && Mp.guestConn) Mp.guestConn.send({ t: "cover", ho, value: val }); return; }
        orig(ho, val);
      };
    }
    document.addEventListener("click", (e) => {
      const b = e.target && e.target.closest ? e.target.closest("#doActionBtn") : null;
      if (b) this.onDoActionClick(e);
    }, true);
    if (!this._barInt) this._barInt = setInterval(() => this.renderBar(), 250);
    if (window.MpFlow) MpFlow.install();
  },

  /* ===== ホスト：ターン制御 ===== */
  memberForHo(ho) { return Mp.members.find((x) => x.ho === ho) || null; },
  hostWaitsFor(c) {
    if (Mp.role !== "host" || !this.hostActive || !c || c.isPlayer) return false;
    const m = this.memberForHo(c.ho);
    return !!(m && !m.isHost && m.state === "on" && !m.npcTakeover);
  },
  beginRemoteTurn(c) {
    const m = this.memberForHo(c.ho);
    if (!m) { runQueue(); return; }
    currentPC = c;
    showPlayerAction(c);
    const limit = Mp.settings.timeLimit || 90;
    this.awaiting = { member: m, ho: c.ho, deadline: Date.now() + limit * 1000, paused: false, remain: limit * 1000, timeouts: 0, limit };
    this.sendSnapshot();
    Mp._hostSend(m.id, { t: "turn", ho: c.ho, deadline: this.awaiting.deadline });
    this.renderBar();
  },
  _awaitChar() { return this.awaiting && S && S.party ? S.party.find((x) => x.ho === this.awaiting.ho) : null; },
  onTimeout() {
    const a = this.awaiting; if (!a || a.paused) return;
    const m = a.member;
    if (m.mpNpcOk) return this.npcize("時間切れ");
    if (a.timeouts >= 1) return this.npcize("時間切れ（2回連続）");
    a.paused = true;
    Mp._hostBroadcast({ t: "timerAll", ho: a.ho, paused: true });
    $("mpNpcModalText").textContent = `${m.name}（HO${a.ho}）の入力が制限時間内にありませんでした。このキャラをNPCにしますか？`;
    $("mpNpcModal").style.display = "flex";
    if (window.SoundFX) SoundFX.play("select");
    this.renderBar();
  },
  answerNpcPrompt(yes) {
    $("mpNpcModal").style.display = "none";
    const a = this.awaiting; if (!a) return;
    if (window.SoundFX) SoundFX.play(yes ? "confirm" : "cancel");
    if (yes) { a.member.mpNpcOk = true; this.npcize("時間切れ"); return; }
    a.timeouts++;
    a.deadline = Date.now() + a.limit * 1000;
    a.paused = false;
    Mp._hostSend(a.member.id, { t: "timer", ho: a.ho, deadline: a.deadline, paused: false });
    Mp._hostBroadcast({ t: "timerAll", ho: a.ho, paused: false });
    this.renderBar();
  },
  togglePause() {
    const a = this.awaiting; if (!a || Mp.role !== "host") return;
    if (window.SoundFX) SoundFX.play("select");
    if (a.paused && $("mpNpcModal").style.display === "flex") return; // 確認表示中の停止は解除しない
    if (a.paused) { a.deadline = Date.now() + a.remain; a.paused = false; }
    else { a.remain = Math.max(0, a.deadline - Date.now()); a.paused = true; }
    Mp._hostSend(a.member.id, { t: "timer", ho: a.ho, deadline: a.deadline, paused: a.paused });
    Mp._hostBroadcast({ t: "timerAll", ho: a.ho, paused: a.paused });
    this.renderBar();
  },
  hostNpcizeCurrent() { if (this.awaiting) { this.awaiting.member.mpNpcOk = true; this.npcize("ホストの操作"); } },
  npcize(why) {
    const a = this.awaiting; if (!a) return;
    const m = a.member, c = this._awaitChar();
    this.awaiting = null;
    m.npcTakeover = true;
    this.npcFlags[a.ho] = true;
    Mp._hostBroadcast({ t: "npcOn", ho: a.ho, name: m.name });
    Mp._sysChat(`${m.name}（HO${a.ho}）はNPCが操作します（${why}）。`);
    if (window.SoundFX) SoundFX.play("special");
    this.renderBar();
    if (!c) { runQueue(); return; }
    const irr = doNPCAction(c);
    S.qIdx++;
    render();
    if (checkEnd()) return;
    if (irr && S.qIdx < S.queue.length && maybeConsult(irr)) return;
    runQueue();
  },
  hostMemberGone(m) {
    // ゲーム中の切断：そのHOはNPC引き継ぎ
    if (m.ho) {
      m.npcTakeover = true;
      this.npcFlags[m.ho] = true;
      Mp._hostBroadcast({ t: "npcOn", ho: m.ho, name: m.name });
      Mp._sysChat(`${m.name}（HO${m.ho}）が切断されました。これ以降はNPCが操作します`);
    }
    if (this.awaiting && this.awaiting.member === m) {
      const a = this.awaiting; this.awaiting = null;
      const c = S && S.party ? S.party.find((x) => x.ho === a.ho) : null;
      if (c) {
        const irr = doNPCAction(c);
        S.qIdx++; render();
        if (!checkEnd()) { if (!(irr && S.qIdx < S.queue.length && maybeConsult(irr))) runQueue(); }
      }
    }
    this.renderBar();
  },
  onMemberReturn(m) {
    // 再接続：現在の戦闘状態を送り直し、復帰ボタンで操作を取り戻せる状態にする
    if (this.hostActive) {
      Mp._hostSend(m.id, { t: "battleStart" });
      const snap = this.buildSnapshot();
      Mp._hostSend(m.id, Object.assign({ t: "snap" }, snap));
      if (m.npcTakeover) Mp._hostSend(m.id, { t: "npcOn", ho: m.ho, name: m.name });
    }
    this.renderBar();
  },
  requestReturn() {
    if (window.SoundFX) SoundFX.play("select");
    if (Mp.role === "guest" && Mp.guestConn) Mp.guestConn.send({ t: "return" });
    else if (Mp.role === "host") { /* ホスト自身は対象外 */ }
  },

  /* ===== ホスト：ゲストからのメッセージ ===== */
  hostOnMsg(m, msg) {
    if (!msg || !msg.t) return;
    if (msg.t === "act") {
      const a = this.awaiting;
      if (a && a.member === m) this.executeRemote(msg);
    } else if (msg.t === "return") {
      if (m.npcTakeover) {
        m.npcTakeover = false; m.mpNpcOk = false;
        this.npcFlags[m.ho] = false;
        Mp._hostBroadcast({ t: "npcOff", ho: m.ho, name: m.name });
        Mp._sysChat(`${m.name}（HO${m.ho}）が復帰しました。`);
        if (window.SoundFX) SoundFX.play("confirm");
        this.renderBar();
      }
    } else if (msg.t === "cover") {
      if (msg.ho === m.ho && S) { if (!S.cover) S.cover = {}; S.cover[msg.ho] = msg.value; this.sendSnapshot(); }
    } else if (msg.t === "propose") {
      this.hostPropose(m, msg);
    } else if (msg.t === "vote") {
      this.recordVote(m, msg);
    }
  },
  executeRemote(msg) {
    const a = this.awaiting; if (!a) return;
    const c = this._awaitChar();
    this.awaiting = null;
    if (!c) { runQueue(); return; }
    currentPC = c;
    showPlayerAction(c);
    const btn = [...document.querySelectorAll("#actionCard button[data-act]")].find((b) => b.dataset.act === msg.act);
    if (btn) btn.click();
    const ts = $("targetSel");
    if (ts && msg.target != null && [...ts.options].some((o) => o.value === String(msg.target))) ts.value = String(msg.target);
    const te = $("teyeChk"); if (te) te.checked = !!msg.teye;
    this._executing = true;
    $("doActionBtn").click();
    this._executing = false;
    this.renderBar();
  },

  /* ===== スナップショット ===== */
  buildSnapshot() {
    const st = JSON.parse(stringifySafe(S));
    delete st.logSegments;
    // 立ち絵：送信した参加者はそのデータを配る。送らない参加者は、本人が選んだ表示（シルエット／デフォルト）をマーカーで配る
    const P = {};
    for (const c of S.party || []) {
      const m = Mp.members.find((x) => x.ho === c.ho && x.state !== "off" && !x.spectator) || Mp.members.find((x) => x.ho === c.ho && !x.spectator);
      const styleOf = (mm) => (mm ? (mm.portraitStyle || "silhouette") : (Mp.prefs().portraitStyle === "default" ? "default" : "silhouette"));
      if (m && !m.isHost) {
        if (m.portraitOn && Mp._portraits[m.id]) P[c.ho] = Mp._portraits[m.id];
        else if (styleOf(m) === "default") P[c.ho] = { mpDefault: true, normal: "portraits/ho" + c.ho + "-default.png" };
        else P[c.ho] = { mpSilhouette: true };
      } else if (m && m.isHost) {
        if (Mp.prefs().sendPortrait && S.portraits && S.portraits[c.ho]) P[c.ho] = S.portraits[c.ho];
        else if (Mp.prefs().portraitStyle === "default") P[c.ho] = { mpDefault: true, normal: "portraits/ho" + c.ho + "-default.png" };
        else P[c.ho] = { mpSilhouette: true };
      } else if (S.portraits && S.portraits[c.ho]) P[c.ho] = S.portraits[c.ho];
    }
    st.portraits = P;
    st.queue = (S.queue || []).map((q) => ({ type: q.type, ho: q.type === "pc" ? q.ref.ho : null, ei: q.type === "en" ? S.enemies.indexOf(q.ref) : null, dex: q.dex, baseDex: q.baseDex, tie: q.tie }));
    const logEl = $("log");
    const logHtml = logEl ? [...logEl.children].slice(-250).map((k) => k.outerHTML).join("") : "";
    return {
      state: st, logHtml,
      flags: { SPECIAL: window.SPECIAL, FUN: window.FUN, PASSIVE: window.PASSIVE, HO5: window.HO5, REFUND: window.REFUND },
      over: !!S.over, battleIdx: S.battleIdx,
      npcFlags: Object.assign({}, this.npcFlags),
    };
  },
  sendSnapshot() {
    if (Mp.role !== "host" || !S) return;
    Mp._hostBroadcast(Object.assign({ t: "snap" }, this.buildSnapshot()));
  },
  onRender() {
    if (Mp.role !== "host" || !this.hostActive || !S) return;
    const hash = [S.battleIdx, S.round, S.qIdx, S.party.map((c) => c.hp + "/" + c.sp).join(","), (S.enemies || []).map((e) => e.hp).join(","), S.over ? 1 : 0, ($("log") ? $("log").children.length : 0)].join("|");
    if (hash === this._lastHash) return;
    this._lastHash = hash;
    if (this._snapTO) return;
    this._snapTO = setTimeout(() => {
      this._snapTO = null;
      if (!this.hostActive) return;
      this.sendSnapshot();
      if (S.over) { this.hostActive = false; Mp._hostBroadcast({ t: "battleEnd" }); }
    }, 120);
  },
  broadcastBattleStart() {
    this.npcFlags = {};
    for (const m of Mp.members) if (m.npcTakeover) this.npcFlags[m.ho] = true;
    Mp._hostBroadcast({ t: "battleStart" });
    this.sendSnapshot();
    this.renderBar();
  },

  /* ===== ゲスト：配信の反映 ===== */
  onBroadcast(msg) {
    if (!msg || !msg.t) return false;
    switch (msg.t) {
      case "battleStart": {
        this.guestActive = true;
        this.myHo = (Mp.me() || {}).ho || 0;
        for (const id of ["mpLobby", "mpWait", "titleCard"]) { const el = $(id); if (el) el.classList.add("hidden"); }
        const g = $("game"); if (g) g.classList.remove("hidden");
        this.renderBar();
        return true;
      }
      case "snap": this.applySnapshot(msg); return true;
      case "turn": {
        if (msg.ho === this.myHo && !this.npcFlags[this.myHo]) {
          this.deadline = msg.deadline; this.pausedShown = false;
          const c = S && S.party ? S.party.find((x) => x.ho === this.myHo) : null;
          if (c) { currentPC = c; this.guestTurn = true; showPlayerAction(c); }
        }
        this.renderBar();
        return true;
      }
      case "timer": if (msg.ho === this.myHo) { this.deadline = msg.deadline; this.pausedShown = !!msg.paused; } this.renderBar(); return true;
      case "timerAll": this.pausedShown = !!msg.paused; this.renderBar(); return true;
      case "npcOn": this.npcFlags[msg.ho] = true; if (msg.ho === this.myHo) this.guestTurn = false; this.renderBar(); return true;
      case "npcOff": this.npcFlags[msg.ho] = false; this.renderBar(); return true;
      case "battleEnd": {
        this.guestActive = false; this.guestTurn = false;
        const w = $("mpWait"); if (w) { w.classList.remove("hidden"); $("mpWaitMsg").textContent = "戦闘が終了しました。ホストの進行を待っています。"; }
        const g = $("game"); if (g) g.classList.add("hidden");
        this.renderBar();
        return true;
      }
      case "bgm": this.applyBgm(msg); return true;
      case "prop": this.prop = msg.prop; this.renderVotePanel(); return true;
      case "propResult": this.prop = null; this.renderVotePanel(); Mp._sysChat(msg.text); return true;
    }
    return false;
  },
  applySnapshot(msg) {
    if (Mp.role === "host") return;
    const st = msg.state; if (!st) return;
    const flags = msg.flags || {};
    for (const k of Object.keys(flags)) window[k] = flags[k];
    const q = st.queue || [];
    S = st;
    if (!S.portraits) S.portraits = {};
    // 立ち絵ストアへ反映（マーカーは実際の表示データへ変換する：シルエット／デフォルト絵）
    if (window.Portraits && Portraits.store) {
      const byHo = {};
      const SIL = Portraits.srcFor ? Portraits.srcFor({ ho: 99, isPlayer: true }, "normal") : null;
      for (const k of Object.keys(S.portraits)) {
        const v = S.portraits[k];
        if (!v) continue;
        if (v.mpSilhouette) { if (SIL) byHo[k] = { normal: SIL }; }
        else if (v.mpDefault) byHo[k] = { normal: v.normal };
        else byHo[k] = v;
      }
      Portraits.store.byHo = byHo;
    }
    if (!S.logSegments) S.logSegments = [];
    S.queue = q.map((e) => ({ type: e.type, ref: e.type === "pc" ? S.party.find((c) => c.ho === e.ho) : S.enemies[e.ei], dex: e.dex, baseDex: e.baseDex, tie: e.tie }));
    this.npcFlags = msg.npcFlags || this.npcFlags;
    const g = $("game"); if (g) g.classList.remove("hidden");
    const logEl = $("log"); if (logEl && msg.logHtml != null) logEl.innerHTML = msg.logHtml;
    render();
    this.renderBar();
  },
  onDoActionClick(e) {
    if (Mp.role === "guest" && this.guestTurn) {
      e.stopPropagation(); e.preventDefault();
      const tv = $("targetSel") ? $("targetSel").value : null;
      const te = $("teyeChk");
      if (Mp.guestConn) Mp.guestConn.send({ t: "act", act: selAction, target: tv, teye: te ? !!te.checked : false });
      this.guestTurn = false;
      const ac = $("actionCard"); if (ac) ac.classList.add("hidden");
      if (window.SoundFX) SoundFX.play("confirm");
      this.renderBar();
      return;
    }
    if (Mp.role === "host" && this.awaiting && !this._executing) { e.stopPropagation(); e.preventDefault(); }
  },

  /* ===== 相談の権限 ===== */
  applyConsultPermissions() {
    if (!Mp.role || !S || !S.party) return;
    const myHo = Mp.role === "host" ? (S.party.find((c) => c.isPlayer) || {}).ho : this.myHo;
    const humanControlled = (ho) => { const m = this.memberForHo(ho); return !!(m && m.state === "on" && !m.npcTakeover); };
    for (const c of S.party) {
      const cov = $("cover_" + c.ho), pl = $("plan_" + c.ho);
      if (cov) cov.disabled = !(c.ho === myHo || (Mp.role === "host" && !humanControlled(c.ho)));
      if (pl) pl.disabled = !(Mp.role === "host" && !humanControlled(c.ho));
    }
    const gs = $("globalSel"); if (gs) gs.disabled = !(Mp.role === "host" && Mp.settings && Mp.settings.rule === "host");
    const fs = $("focusSel"); if (fs) fs.disabled = Mp.role !== "host";
  },

  /* ===== 提案・投票・承認 ===== */
  proposeGlobal() {
    const sel = $("mpPropGlobal");
    const label = sel.options[sel.selectedIndex].textContent;
    this.propose({ kind: "global", value: sel.value, label: "全体指示を「" + label + "」に変更" });
  },
  propose(p) {
    if (window.SoundFX) SoundFX.play("select");
    if (Mp.role === "host") this.hostPropose(Mp.me(), p);
    else if (Mp.guestConn) Mp.guestConn.send(Object.assign({ t: "propose" }, p));
  },
  _propPublic() { const p = this.prop; return { kind: p.kind, ho: p.ho, value: p.value, label: p.label, from: p.from, fromName: p.fromName, votes: p.votes }; },
  hostPropose(from, p) {
    if (!from) return;
    const rule = Mp.settings.rule;
    if (rule === "host") {
      if (from.isHost) { this.applyProposal(p); Mp._hostBroadcast({ t: "propResult", ok: true, text: p.label + "：ホストが決定しました。" }); }
      else {
        this.prop = Object.assign({}, p, { from: from.id, fromName: from.name, votes: {} });
        $("mpApproveText").textContent = `${from.name} さんの提案：${p.label}`;
        $("mpApproveModal").style.display = "flex";
      }
      return;
    }
    this.prop = Object.assign({}, p, { from: from.id, fromName: from.name, votes: { [from.id]: "yes" } });
    Mp._hostBroadcast({ t: "prop", prop: this._propPublic() });
    this.renderVotePanel();
    this.checkVoteEnd();
  },
  answerApprove(yes) {
    $("mpApproveModal").style.display = "none";
    if (!this.prop) return;
    const p = this.prop; this.prop = null;
    if (window.SoundFX) SoundFX.play(yes ? "confirm" : "cancel");
    if (yes) this.applyProposal(p);
    Mp._hostBroadcast({ t: "propResult", ok: yes, text: p.label + (yes ? "：承認されました。" : "：却下されました。") });
  },
  recordVote(m, msg) {
    if (!this.prop || Mp.role !== "host") return;
    this.prop.votes[m.id] = msg.yes ? "yes" : "no";
    Mp._hostBroadcast({ t: "prop", prop: this._propPublic() });
    this.renderVotePanel();
    this.checkVoteEnd();
  },
  castVote(yes) {
    if (!this.prop) return;
    if (window.SoundFX) SoundFX.play("select");
    if (Mp.role === "host") this.recordVote(Mp.me(), { yes });
    else if (Mp.guestConn) Mp.guestConn.send({ t: "vote", yes });
  },
  checkVoteEnd() {
    const p = this.prop; if (!p || Mp.role !== "host") return;
    const voters = Mp.members.filter((x) => x.state === "on" && !x.spectator);
    if (Object.keys(p.votes).length < voters.length) return;
    const yes = voters.filter((x) => p.votes[x.id] === "yes").length;
    const no = voters.filter((x) => p.votes[x.id] === "no").length;
    this.prop = null;
    if (yes > no) { this.applyProposal(p); Mp._hostBroadcast({ t: "propResult", ok: true, text: `${p.label}：多数決で可決（賛成${yes}／反対${no}）。` }); }
    else if (no > yes) { Mp._hostBroadcast({ t: "propResult", ok: false, text: `${p.label}：多数決で否決（賛成${yes}／反対${no}）。` }); }
    else {
      // 同数：提案者と反対側の代表でダイスバトル（1D100・低い方）
      let a, b; do { a = 1 + Math.floor(Math.random() * 100); b = 1 + Math.floor(Math.random() * 100); } while (a === b);
      const win = a < b;
      if (win) this.applyProposal(p);
      Mp._hostBroadcast({ t: "propResult", ok: win, text: `${p.label}：同数のためダイスバトル（提案側 ${a} ／ 反対側 ${b}）→ ${win ? "可決" : "否決"}。` });
    }
    this.renderVotePanel();
  },
  applyProposal(p) {
    if (!S) return;
    if (p.kind === "returnHome") { if (typeof confirmReturnHome === "function") confirmReturnHome(); return; }
    if (p.kind === "storyChoice") { if (window.MpFlow) MpFlow.applyStoryChoice(p.value); return; }
    if (p.kind === "global") { S.globalOrder = p.value; const gs = $("globalSel"); if (gs) gs.value = p.value; }
    else if (p.kind === "plan") { if (S.plans) S.plans[p.ho] = p.value; }
    else if (p.kind === "cover") { if (!S.cover) S.cover = {}; S.cover[p.ho] = p.value; }
    this.sendSnapshot();
  },
  renderVotePanel() {
    const el = $("mpVotePanel"); if (!el) return;
    const p = this.prop;
    if (!p) { el.style.display = "none"; el.innerHTML = ""; return; }
    el.style.display = "";
    const myVote = Mp.myId ? (p.votes || {})[Mp.myId] : null;
    const cnt = Object.keys(p.votes || {}).length;
    el.innerHTML = `<div class="small">提案（${p.fromName}）：${p.label}<br>投票 ${cnt} 件` +
      (myVote ? `（あなたは${myVote === "yes" ? "賛成" : "反対"}に投票済み）` : "") +
      `</div><button type="button" onclick="MpBattle.castVote(true)">賛成</button> <button type="button" class="sub" onclick="MpBattle.castVote(false)">反対</button>`;
  },

  /* ===== BGM同期 ===== */
  async onBgm(scene) {
    if (Mp.role !== "host" || Mp.phase !== "game" || !scene || !window.Bgm) return;
    const mode = Bgm.modeOf ? Bgm.modeOf(scene) : "default";
    const msg = { t: "bgm", scene, mode };
    if (mode === "upload") {
      try {
        if (!this._bgmCache) this._bgmCache = await Bgm.exportData();
        const tr = this._bgmCache.tracks && this._bgmCache.tracks[scene];
        if (tr && tr.b64) msg.dataUrl = "data:" + (tr.type || "audio/mpeg") + ";base64," + tr.b64;
      } catch (e) {}
    }
    Mp._hostBroadcast(msg);
  },
  applyBgm(msg) {
    if (Mp.role === "host") return;
    if (msg.mode === "none") { if (window.Bgm) Bgm.stop(); this._stopGuestBgm(); return; }
    if (msg.mode === "upload" && msg.dataUrl) {
      if (window.Bgm) Bgm.stop();
      if (this._guestBgmScene === msg.scene && this._guestBgm) return;
      this._guestBgmScene = msg.scene;
      try {
        if (!this._guestBgm) { this._guestBgm = new Audio(); this._guestBgm.loop = true; }
        this._guestBgm.src = msg.dataUrl;
        this._guestBgm.volume = window.SoundFX && SoundFX.bgmOn ? Math.min(1, Math.max(0, SoundFX.bgmVol)) : 0;
        const pr = this._guestBgm.play(); if (pr && pr.catch) pr.catch(() => {});
      } catch (e) {}
      return;
    }
    this._stopGuestBgm();
    if (window.Bgm) Bgm.play(msg.scene);
  },
  _stopGuestBgm() { if (this._guestBgm) { try { this._guestBgm.pause(); } catch (e) {} this._guestBgmScene = null; } },

  /* ===== バー表示 ===== */
  renderBar() {
    const bar = $("mpBattleBar"); if (!bar) return;
    const active = (Mp.role === "host" && this.hostActive) || (Mp.role === "guest" && this.guestActive);
    if (!active || Mp.phase !== "game") { bar.style.display = "none"; return; }
    bar.style.display = "";
    const st = $("mpBattleStatus");
    let txt = "";
    if (Mp.role === "host" && this.awaiting) {
      const a = this.awaiting;
      const remain = a.paused ? Math.ceil(a.remain / 1000) : Math.max(0, Math.ceil((a.deadline - Date.now()) / 1000));
      txt = `${a.member.name}（HO${a.ho}）の入力待ち… 残り ${remain} 秒${a.paused ? "（停止中）" : ""}`;
      if (!a.paused && Date.now() >= a.deadline) this.onTimeout();
    } else if (Mp.role === "guest" && this.guestTurn) {
      const remain = this.pausedShown ? "―" : Math.max(0, Math.ceil((this.deadline - Date.now()) / 1000));
      txt = `あなたのターンです（残り ${remain} 秒）`;
    } else {
      const npcHos = Object.keys(this.npcFlags).filter((h) => this.npcFlags[h]);
      txt = npcHos.length ? `NPCが操作中：${npcHos.map((h) => "HO" + h).join("、")}` : "相手のターンを待っています";
    }
    st.textContent = txt;
    $("mpTimerPauseBtn").style.display = Mp.role === "host" && this.awaiting ? "" : "none";
    $("mpTimerPauseBtn").textContent = this.awaiting && this.awaiting.paused ? "タイマーを再開する" : "タイマーを止める";
    $("mpNpcBtn").style.display = Mp.role === "host" && this.awaiting ? "" : "none";
    $("mpReturnBtn").style.display = Mp.role === "guest" && this.npcFlags[this.myHo] ? "" : "none";
  },
};
window.MpBattle = MpBattle;

/* ============================================================
   SECTION 19C: MULTIPLAYER FLOW SYNC （物語・作戦タイム・セーブ／Phase 3）
   - 物語：ホストが送り、ゲストは同じ場面を再生表示する。送り・スキップはホストのみ。
   - 作戦タイム：操作はホストか指名された回復担当のみ（担当の操作はホストへ中継）。
   - 部屋突入：全員の準備確認 → ホストの突入ボタン。
   - セーブ：ホスト実行＋配布、枠（自ホスト4＋参加4＋オート1）、セッションID＋終了フラグ。
   ============================================================ */
const MpFlow = {
  installed: false, scene: "none", leadId: "host",
  readyCheck: null, _entering: false, _readyArmed: false, _autoSaved: {},
  _pendingOffer: null, _pendingHandover: null, _handoverTargetIdx: 0,
  choiceRelay: false, _choiceRelayFor: null, storyVote: null,
  _guestBlock: null, _sceneInt: null, _lastHash: "",
  REC_ALLOW: ["useBetween", "askAutoRecover", "chooseHunt", "confirmShop", "cancelShop", "confirmShopReplace"],
  HOST_KEY: "whMpSavesHost", GUEST_KEY: "whMpSavesGuest", AUTO_KEY: "whMpAutoSave", FIN_KEY: "whMpFinished",

  install() {
    if (this.installed) return;
    this.installed = true;
    const F = this;
    // 物語：Story の入口を役割で振り分ける（ゲストは送れない／担当者は選択を中継）
    if (window.Story) {
      const oNext = window.Story.next, oSkip = window.Story.skip, oChoose = window.Story.choose;
      this._origChoose = oChoose; this._origAdvance = oNext; this._origGoto = storyGoto;
      window.Story.next = function () { if (Mp.role === "guest") return "wait"; return oNext(); };
      window.Story.skip = function () {
        if (Mp.role === "guest") return;
        if (Mp.role === "host" && !confirm("物語をスキップしますか？")) return;
        return oSkip();
      };
      window.Story.choose = function (i) {
        if (Mp.role === "guest") {
          if (F.choiceRelay && Mp.guestConn) { Mp.guestConn.send({ t: "storyPick", i }); F.choiceRelay = false; const ch = $("storyChoices"); if (ch) ch.innerHTML = ""; return; }
          if (F.storyVote && Mp.guestConn) { Mp.guestConn.send({ t: "storyVotePick", i }); const ch = $("storyChoices"); if (ch) ch.innerHTML = ""; }
          return;
        }
        if (Mp.role === "host" && F.storyVote) { F.recordStoryBallot(Mp.me(), i); return; }
        return oChoose(i);
      };
    }
    for (const fnName of ["storySkipToTutorial", "storySkipToResult", "storySkipToBetween"]) {
      if (typeof window[fnName] === "function") {
        const orig = window[fnName];
        window[fnName] = function () {
          if (Mp.role === "guest") return;
          if (Mp.role === "host" && !confirm("物語をスキップしますか？")) return;
          return orig();
        };
      }
    }
    // 部屋突入：準備確認は作戦タイムの締めに行う（showMap の前）。経ていない場合は保険としてその場で確認する
    if (typeof window.startRoom === "function") {
      const orig = window.startRoom;
      this._origStartRoom = orig;
      window.startRoom = function (bi) {
        if (Mp.role === "host" && Mp.phase === "game" && !F._entering) {
          if (F._readyArmed) { F._readyArmed = false; return orig(bi); }
          F.beginReadyCheck("map", bi);
          return;
        }
        if (Mp.role === "guest") return;
        return orig(bi);
      };
    }
    if (typeof window.showMap === "function") {
      const origShowMap = window.showMap;
      this._origShowMap = origShowMap;
      window.showMap = function () {
        if (Mp.role === "host" && Mp.phase === "game" && !F._readyArmed && !F.readyCheck && F.scene === "between" && !(typeof S !== "undefined" && S && S.pendingNpcBuys && S.pendingNpcBuys.length)) { F.beginReadyCheck("between"); return; }
        if (Mp.role === "guest") return;
        return origShowMap();
      };
    }
    // 帰還：パーティ全体の投票で決める
    if (typeof window.askReturnHome === "function") {
      const orig = window.askReturnHome;
      window.askReturnHome = function () {
        if (Mp.role === "host" || Mp.role === "guest") { MpBattle.propose({ kind: "returnHome", label: "元の世界へ帰る（END分岐）" }); return; }
        return orig();
      };
    }
    // 作戦タイム表示：節目オートセーブ＋同期フック＋EPショップ（MP）描画
    if (typeof showBetween === "function") {
      const orig = showBetween;
      showBetween = function (kind, extra) {
        const r = orig(kind, extra);
        F.onShowBetween(kind);
        if (window.MpShop) MpShop.render();
        return r;
      };
    }
    // エンディング：セッション終了フラグ（全エンディング共通の archiveRunLog をフック）
    if (typeof archiveRunLog === "function") {
      const orig = archiveRunLog;
      archiveRunLog = function () { const r = orig.apply(null, arguments); F.onSessionEnd(); return r; };
    }
    if (typeof startEndingSequence === "function") {
      const orig = startEndingSequence;
      startEndingSequence = function () { const r = orig(); F.onSessionEnd(); return r; };
    }
    // 回復担当の中継クリック捕捉
    document.addEventListener("click", (e) => this.onBetweenClick(e), true);
    // ホストの場面同期ループ
    if (!this._sceneInt) this._sceneInt = setInterval(() => { this.hostSceneTick(); this.renderFlowPanel(); }, 400);
    const sel = $("mpSaveRecvSel"); if (sel) sel.value = MpPrefs.load().saveRecv || "ask";
  },

  /* ===== 場面同期（ホスト→全員） ===== */
  hostScene() {
    if (!S) return "none";
    if (MpBattle.hostActive) return "battle";
    const vis = (id) => { const el = $(id); return el && !el.classList.contains("hidden"); };
    if (vis("story") && S.story) return "story";
    if (vis("between")) return "between";
    if (vis("mapCard")) return "map";
    if (S.party) return "ingame";
    return "none";
  },
  forceScene() { this._lastHash = null; this.hostSceneTick(); },
  hostSceneTick() {
    if (Mp.role !== "host" || Mp.phase !== "game" || !S) return;
    const sc = this.hostScene();
    this.scene = sc;
    if (sc === "battle" || sc === "none") return;
    let hash = sc;
    if (sc === "story" && S.story) hash += "|" + S.story.block + "|" + S.story.line + "|" + (S.story.pendingChoice ? 1 : 0) + "|" + S.story.phase;
    else if (sc === "between") hash += "|" + S.party.map((c) => c.hp + "/" + c.sp + "/" + (c.wounds || 0)).join(",") + "|" + S.inv.potion + "|" + S.inv.soul + "|" + (S.recLog || []).length + "|" + (S.pendingNpcBuys || []).length + "|" + S.party.map((c) => (c.ep || 0) + ":" + (c.passives || []).join("+")).join(",");
    else if (sc === "map") hash += "|" + JSON.stringify(S.clearedRooms || {}) + "|" + S.battleIdx;
    else hash += "|" + (S.story ? S.story.block : "");
    if (hash === this._lastHash) return;
    this._lastHash = hash;
    Mp._hostBroadcast(Object.assign({ t: "scene", scene: sc }, MpBattle.buildSnapshot()));
    if (sc === "story") this.routeStoryChoice();
  },
  onBroadcast(msg) {
    if (!msg || !msg.t) return false;
    switch (msg.t) {
      case "scene": this.applyScene(msg); return true;
      case "readyCheck": this.readyCheck = { room: msg.room, title: msg.title, mode: msg.mode || "between", answers: {} }; this.renderReady(); return true;
      case "readyState": if (this.readyCheck) { this.readyCheck.answers = msg.answers || {}; this.renderReady(); } return true;
      case "readyGo": case "readyCancel": this.readyCheck = null; this.renderReady(); return true;
      case "lead": this.leadId = msg.id; this.applyBetweenPermissions(); return true;
      case "saveOffer": this.onSaveOffer(msg.entry, msg.auto); return true;
      case "sessionFinished": this.mergeFinished([msg.sessionId]); return true;
      case "finishedSync": this.mergeFinished(msg.list || []); return true;
      case "handoverOffer": this._pendingHandover = msg.entry; $("mpHandoverText").textContent = `ホストから交代のお願いが届きました。セーブ地点（${msg.entry.progress}）から、あなたが新しいホストとして再開します。`; $("mpHandoverModal").style.display = "flex"; return true;
      case "storyChoice": {
        this.choiceRelay = true;
        if (typeof renderStoryChoices === "function") renderStoryChoices(msg.opts.map((label) => ({ label, goto: null })));
        return true;
      }
      case "storyVote": this.storyVote = { opts: msg.opts, ballots: {} }; return true;
    }
    return false;
  },
  applyScene(msg) {
    if (Mp.role === "host") return;
    MpBattle.applySnapshot(msg);
    this.scene = msg.scene;
    const show = (id, on) => { const el = $(id); if (el) el.classList.toggle("hidden", !on); };
    if (msg.scene === "story") {
      show("story", true); show("between", false); show("mapCard", false); show("mpWait", false); show("mpLobby", false);
      this.replayStory();
    } else if (msg.scene === "between") {
      show("between", true); show("story", false); show("mapCard", false); show("mpWait", false); show("mpLobby", false);
      try { showBetween("next", ""); } catch (e) {}
      this.applyBetweenPermissions();
    } else if (msg.scene === "map") {
      show("mapCard", true); show("between", false); show("story", false); show("mpWait", false); show("mpLobby", false);
      try { (this._origShowMap || showMap)(); } catch (e) {}
    } else if (msg.scene === "ingame") {
      show("mpWait", true);
    }
  },
  replayStory() {
    if (!S || !S.story) return;
    const target = { block: S.story.block, line: S.story.line, pending: S.story.pendingChoice };
    try {
      if (this._guestBlock !== target.block) { this._origGoto(target.block); this._guestBlock = target.block; }
      let guard = 0;
      while (S.story.line < target.line && guard++ < 600) {
        const r = this._origAdvance();
        if (r !== "line") break;
      }
      if (S.story.pendingChoice && !this.choiceRelay) {
        const ch = $("storyChoices");
        if (ch) for (const b of ch.querySelectorAll("button")) b.disabled = true;
      }
    } catch (e) {}
  },

  /* ===== 物語の選択ルーティング ===== */
  routeStoryChoice() {
    if (!S || !S.story || !S.story.pendingChoice) { this._choiceRelayFor = null; return; }
    const block = S.story.block;
    const personalHo = (block === "ho3_choice" || block === "return_choice") ? 3 : 0;
    if (personalHo) {
      const owner = Mp.members.find((x) => x.ho === personalHo && !x.isHost);
      if (owner && owner.state === "on" && !owner.npcTakeover) {
        if (this._choiceRelayFor === owner.id) return;
        this._choiceRelayFor = owner.id;
        const ch = $("storyChoices");
        if (ch) for (const b of ch.querySelectorAll("button")) b.disabled = true;
        const blk = STORY_BLOCKS[block];
        const ln = blk && blk.lines[S.story.line];
        const opts = ln && ln.choice ? ln.choice.map((o) => o.label) : [];
        Mp._hostSend(owner.id, { t: "storyChoice", opts });
        Mp._sysChat(`HO${personalHo}の分岐は担当の ${owner.name} さんが選びます。`);
      }
      return;
    }
    // パーティ全体の選択（現行データには無いが汎用に投票で決める）
    if (!this.storyVote) {
      const blk = STORY_BLOCKS[block];
      const ln = blk && blk.lines[S.story.line];
      const opts = ln && ln.choice ? ln.choice.map((o) => o.label) : [];
      if (opts.length) {
        this.storyVote = { opts, ballots: {} };
        Mp._hostBroadcast({ t: "storyVote", opts });
        Mp._sysChat("パーティ全体の選択です。全員で投票してください（物語の選択肢ボタンから投票できます）。");
      }
    }
  },
  recordStoryBallot(m, i) {
    if (!this.storyVote || !m) return;
    this.storyVote.ballots[m.id] = i;
    const voters = Mp.members.filter((x) => x.state === "on" && !x.spectator);
    Mp._sysChat(`${m.name} さんが投票しました（${Object.keys(this.storyVote.ballots).length}/${voters.length}）。`);
    if (Object.keys(this.storyVote.ballots).length < voters.length) return;
    const counts = {};
    for (const id of Object.keys(this.storyVote.ballots)) { const v = this.storyVote.ballots[id]; counts[v] = (counts[v] || 0) + 1; }
    const max = Math.max(...Object.values(counts));
    const tied = Object.keys(counts).filter((k) => counts[k] === max).map(Number);
    let win = tied[0];
    if (tied.length > 1) {
      let best = null, bestRoll = 999;
      for (const t of tied) { const r = 1 + Math.floor(Math.random() * 100); if (r < bestRoll) { bestRoll = r; best = t; } }
      win = best;
      Mp._sysChat(`同数のためダイスバトルで決定しました。`);
    }
    this.storyVote = null;
    this.applyStoryChoice(win);
  },
  applyStoryChoice(i) { if (this._origChoose) this._origChoose(i); this._lastHash = ""; },

  /* ===== 突入の準備確認（作戦タイムの締めに行う） ===== */
  beginReadyCheck(mode, bi) {
    const title = bi != null ? ((BATTLES[bi] || {}).title || "部屋") : "次の部屋";
    this.readyCheck = { mode: mode || "between", room: bi != null ? bi : null, title, answers: {} };
    Mp._hostBroadcast({ t: "readyCheck", room: this.readyCheck.room, title, mode: this.readyCheck.mode });
    this.renderReady();
    if (window.SoundFX) SoundFX.play("select");
  },
  answerReady(yes) {
    if (window.SoundFX) SoundFX.play(yes ? "confirm" : "cancel");
    if (Mp.role === "host") this._hostReadyAnswer(Mp.me(), yes);
    else if (Mp.guestConn) {
      Mp.guestConn.send({ t: "readyCheck", ready: yes });
      if (!yes) { this.readyCheck = null; this.renderReady(); }
      else { if (this.readyCheck) this.readyCheck.answers[Mp.myId] = true; this.renderReady(); }
    }
  },
  _hostReadyAnswer(m, yes) {
    if (!this.readyCheck || !m || m.spectator) return;
    if (!yes) {
      Mp._hostBroadcast({ t: "readyCancel" });
      Mp._sysChat(this.readyCheck.mode === "map" ? `${m.name} さんがまだ準備中です。部屋選択に戻ります。` : `${m.name} さんがまだ準備中です。作戦タイムに戻ります。`);
      this.readyCheck = null; this.renderReady();
      return;
    }
    this.readyCheck.answers[m.id] = true;
    Mp._hostBroadcast({ t: "readyState", answers: this.readyCheck.answers });
    this.renderReady();
  },
  enterRoom() {
    if (Mp.role !== "host" || !this.readyCheck) return;
    const rc = this.readyCheck;
    Mp._hostBroadcast({ t: "readyGo" });
    this.readyCheck = null; this.renderReady();
    if (window.SoundFX) SoundFX.play("confirm");
    if (rc.mode === "map" && rc.room != null) {
      this._entering = true;
      try { this._origStartRoom(rc.room); } finally { this._entering = false; }
    } else {
      // 作戦タイムでの確認が済んだので、マップへ進んで部屋を選べる状態にする
      this._readyArmed = true;
      Mp._sysChat("全員の準備が完了しました。ホストはマップで部屋を選んでください。");
      if (this._origShowMap) this._origShowMap();
    }
  },
  cancelReady() {
    if (Mp.role !== "host") return;
    Mp._hostBroadcast({ t: "readyCancel" });
    this.readyCheck = null; this.renderReady();
  },
  renderReady() {
    const modal = $("mpReadyModal");
    if (!modal) return;
    if (!this.readyCheck) { modal.style.display = "none"; return; }
    modal.style.display = "flex";
    $("mpReadyText").textContent = this.readyCheck.mode === "map"
      ? `「${this.readyCheck.title}」に突入します。全員の準備ができたらホストが突入します。`
      : "作戦タイムの用事（回復・EPショップでの購入など）は済みましたか？全員が準備完了したら、ホストが突入してマップへ進みます。";
    const ans = this.readyCheck.answers || {};
    $("mpReadyList").innerHTML = Mp.members.filter((x) => x.state === "on" && !x.spectator).map((m) => `<div class="mpMember${ans[m.id] ? " ready" : ""}"><span class="mpdot ${ans[m.id] ? "on" : "wait"}"></span>${Mp.displayName(m) || m.name}${m.isHost ? "（ホスト）" : ""} <span class="small">${ans[m.id] ? "準備完了" : "未回答"}</span></div>`).join("");
    const allReady = Mp.members.filter((x) => x.state === "on" && !x.spectator).every((m) => ans[m.id]);
    $("mpEnterBtn").style.display = Mp.role === "host" ? "" : "none";
    $("mpEnterBtn").disabled = !allReady;
    $("mpReadyCancelBtn").style.display = Mp.role === "host" ? "" : "none";
    const meAns = ans[Mp.myId];
    $("mpReadyOkBtn").disabled = !!meAns || !!Mp.spectator;
  },

  /* ===== 作戦タイム：担当制と中継 ===== */
  cycleLead() {
    if (Mp.role !== "host") return;
    const ids = ["host", ...Mp.members.filter((x) => !x.isHost && x.state === "on").map((x) => x.id)];
    const next = ids[(ids.indexOf(this.leadId) + 1) % ids.length];
    this.leadId = next;
    Mp._hostBroadcast({ t: "lead", id: next });
    const m = Mp.members.find((x) => x.id === next);
    Mp._sysChat(`回復担当は ${next === "host" ? "ホスト" : (m ? m.name : "")} さんです。`);
    if (window.SoundFX) SoundFX.play("select");
    this.renderFlowPanel();
  },
  applyBetweenPermissions() {
    if (Mp.role !== "guest") return;
    const can = this.leadId === Mp.myId;
    const root = $("between");
    if (!root) return;
    for (const b of root.querySelectorAll("button")) {
      if (b.closest && b.closest("#mpShopPanel")) continue; // EPショップ（MP）のボタンは担当制で別管理
      if (!can && !b.disabled) { b.disabled = true; b.dataset.mpDis = "1"; }
      else if (can && b.dataset.mpDis) { b.disabled = false; delete b.dataset.mpDis; }
    }
  },
  onBetweenClick(e) {
    if (Mp.role !== "guest" || this.scene !== "between") return;
    const btn = e.target && e.target.closest ? e.target.closest("#between button") : null;
    if (!btn) return;
    if (btn.closest && btn.closest("#mpShopPanel")) return; // EPショップ（MP）のボタンは MpShop が処理する
    if (Mp.spectator) { e.stopPropagation(); e.preventDefault(); return; }
    e.stopPropagation(); e.preventDefault();
    if (this.leadId !== Mp.myId) { Mp._addChat({ t: "chat", from: "sys", name: "", ho: 0, text: "作戦タイムの操作は回復担当のみが行えます。", ts: Date.now(), sys: true }); return; }
    const oc = btn.getAttribute("onclick") || "";
    const mm = oc.match(/^(\w+)\((.*)\)$/s);
    if (!mm || !this.REC_ALLOW.includes(mm[1])) return;
    let args = [];
    try { args = mm[2].trim() ? (new Function("return [" + mm[2] + "]"))() : []; } catch (err) { return; }
    if (Mp.guestConn) Mp.guestConn.send({ t: "recAct", fn: mm[1], args });
    if (window.SoundFX) SoundFX.play("select");
  },
  onShowBetween(kind) {
    if (Mp.role === "host" && Mp.phase === "game" && kind === "next" && S && [0, 3, 6, 12].includes(S.battleIdx) && !S.over && !this._autoSaved[S.battleIdx]) {
      this._autoSaved[S.battleIdx] = 1;
      const entry = this.buildEntry("オートセーブ");
      if (entry) {
        this.storeAuto(entry);
        Mp._hostBroadcast({ t: "saveOffer", entry, auto: true });
        Mp._sysChat("節目のオートセーブを行い、参加者へ配布しました。");
      }
    }
    this._lastHash = "";
  },

  /* ===== セーブ ===== */
  loadBank(key) { try { const a = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; } },
  saveBank(key, arr) { try { localStorage.setItem(key, JSON.stringify(arr)); } catch (e) {} },
  finishedList() { try { return JSON.parse(localStorage.getItem(this.FIN_KEY) || "[]"); } catch (e) { return []; } },
  mergeFinished(list) {
    const cur = new Set(this.finishedList());
    let changed = false;
    for (const id of list || []) if (id && !cur.has(id)) { cur.add(id); changed = true; }
    if (changed) { try { localStorage.setItem(this.FIN_KEY, JSON.stringify([...cur])); } catch (e) {} }
    return changed;
  },
  isFinished(entry) { return !!entry && this.finishedList().includes(entry.sessionId); },
  progressText() {
    if (!S) return "";
    const cleared = S.clearedRooms ? Object.keys(S.clearedRooms).filter((k) => S.clearedRooms[k]).length : 0;
    const title = (BATTLES[S.battleIdx] || {}).title || "";
    return `${cleared}部屋クリア／到達：${title}`;
  },
  buildEntry(memo) {
    if (!S || typeof writeSave !== "function") return null;
    if (!writeSave()) return null;
    let data = null;
    try { data = JSON.parse(storageGet(SAVE_KEY)); } catch (e) {}
    if (!data) return null;
    return {
      memo: memo || "", savedAt: Date.now(), sessionId: Mp.sessionId, seq: ++Mp.saveSeq,
      progress: this.progressText(),
      members: Mp.members.map((m) => ({ name: m.name, ho: m.ho })),
      data,
    };
  },
  storeAuto(entry) { this.saveBank(this.AUTO_KEY, [entry]); },
  storeToBank(key, entry) {
    const bank = this.loadBank(key);
    while (bank.length < 4) bank.push(null);
    let i = bank.findIndex((x) => !x);
    if (i < 0) {
      let oldest = 0, ot = Infinity;
      bank.forEach((x, j) => { if (x && !this.isFinished(x) && x.savedAt < ot) { ot = x.savedAt; oldest = j; } });
      i = oldest;
    }
    bank[i] = entry;
    this.saveBank(key, bank);
    return i;
  },
  onSaveOffer(entry, auto) {
    if (!entry) return;
    if (this.isFinished(entry)) this.mergeFinished([entry.sessionId]);
    const pref = MpPrefs.load().saveRecv || "ask";
    if (auto) {
      if (pref === "never") return;
      this.storeAuto(entry);
      Mp._addChat({ t: "chat", from: "sys", name: "", ho: 0, text: "オートセーブを受け取りました。", ts: Date.now(), sys: true });
      return;
    }
    if (pref === "never") return;
    if (pref === "auto") { this.storeToBank(this.GUEST_KEY, entry); Mp._addChat({ t: "chat", from: "sys", name: "", ho: 0, text: "セーブデータを受け取りました。", ts: Date.now(), sys: true }); return; }
    this._pendingOffer = entry;
    $("mpSaveOfferText").textContent = `ホストのセーブ「${entry.memo || "（メモなし）"}」（${entry.progress}）を受け取りますか？`;
    $("mpSaveOfferModal").style.display = "flex";
  },
  answerSaveOffer(yes) {
    $("mpSaveOfferModal").style.display = "none";
    if (yes && this._pendingOffer) { this.storeToBank(this.GUEST_KEY, this._pendingOffer); if (window.SoundFX) SoundFX.play("save"); }
    this._pendingOffer = null;
  },
  setSaveRecv(v) { const p = MpPrefs.load(); p.saveRecv = v; MpPrefs.save(p); },
  onSessionEnd() {
    if (Mp.sessionId) {
      this.mergeFinished([Mp.sessionId]);
      if (Mp.role === "host") Mp._hostBroadcast({ t: "sessionFinished", sessionId: Mp.sessionId });
    }
  },
  purgeFinished() {
    for (const key of [this.HOST_KEY, this.GUEST_KEY]) {
      const bank = this.loadBank(key).map((e) => (e && this.isFinished(e) ? null : e));
      this.saveBank(key, bank);
    }
    const auto = this.loadBank(this.AUTO_KEY);
    if (auto[0] && this.isFinished(auto[0])) this.saveBank(this.AUTO_KEY, []);
    this.renderSaveList();
    if (window.SoundFX) SoundFX.play("cancel");
  },
  openSaveModal() { this.renderSaveList(); $("mpSaveModal").style.display = "flex"; if (window.SoundFX) SoundFX.play("select"); },
  closeSaveModal() { $("mpSaveModal").style.display = "none"; },
  _entryRow(entry, bankName, idx) {
    if (!entry) return `<div class="mpMember"><span class="small">${bankName}${idx + 1}：空き</span>${bankName === "自ホスト" && Mp.role === "host" && Mp.phase === "game" ? ` <button type="button" onclick="MpFlow.hostSave(${idx})">ここにセーブ</button>` : ""}</div>`;
    const fin = this.isFinished(entry);
    const mem = (entry.members || []).map((m) => m.name + (m.ho ? `（HO${m.ho}）` : "")).join("、");
    return `<div class="mpMember"><b>${entry.memo || "（メモなし）"}</b>${fin ? " <span style='color:#e06666'>終了したセッション</span>" : ""}<br><span class="small">${entry.progress}／${new Date(entry.savedAt).toLocaleString("ja-JP")}<br>参加：${mem}</span><br>` +
      (bankName === "自ホスト" && Mp.role === "host" && Mp.phase === "game" ? `<button type="button" class="sub" onclick="MpFlow.hostSave(${idx})">上書きセーブ</button> ` : "") +
      (!fin ? `<button type="button" onclick="MpFlow.startResume(${idx},'${bankName}')">このセーブで再開する部屋を作る</button>` : "") +
      `</div>`;
  },
  renderSaveList() {
    const hb = this.loadBank(this.HOST_KEY), gb = this.loadBank(this.GUEST_KEY), ab = this.loadBank(this.AUTO_KEY);
    let h = "<h4>自分のホストセーブ</h4>";
    for (let i = 0; i < 4; i++) h += this._entryRow(hb[i] || null, "自ホスト", i);
    h += "<h4>参加者として受け取ったセーブ</h4>";
    for (let i = 0; i < 4; i++) h += this._entryRow(gb[i] || null, "参加", i);
    h += "<h4>オートセーブ</h4>" + this._entryRow(ab[0] || null, "オート", 0);
    $("mpSaveList").innerHTML = h;
  },
  hostSave(idx) {
    const bank = this.loadBank(this.HOST_KEY);
    if (bank[idx] && !confirm("この枠には既にセーブがあります。上書きしますか？")) return;
    const memo = prompt("セーブのメモ（名前代わり）", bank[idx] ? bank[idx].memo || "" : "");
    if (memo === null) return;
    const entry = this.buildEntry(memo);
    if (!entry) { alert("セーブできませんでした。"); return; }
    while (bank.length < 4) bank.push(null);
    bank[idx] = entry;
    this.saveBank(this.HOST_KEY, bank);
    Mp._hostBroadcast({ t: "saveOffer", entry });
    Mp._sysChat(`セーブしました（${entry.progress}）。参加者へ配布しました。`);
    if (window.SoundFX) SoundFX.play("save");
    this.renderSaveList();
  },
  async startResume(idx, bankName) {
    const key = bankName === "自ホスト" ? this.HOST_KEY : bankName === "参加" ? this.GUEST_KEY : this.AUTO_KEY;
    const entry = this.loadBank(key)[idx];
    if (!entry || this.isFinished(entry)) return;
    if (!confirm(`このセーブから再開しますか？\n${entry.progress}\n参加：${(entry.members || []).map((m) => m.name + (m.ho ? `（HO${m.ho}）` : "")).join("、")}`)) return;
    if (Mp.role) Mp.leave();
    this.closeSaveModal();
    Mp.resumeEntry = entry;
    Mp.openCreate();
    // 再開用の部屋設定を流し込む
    const n = Math.max(2, Math.min(5, (entry.members || []).length || 2));
    $("mpSetMax").value = String(n);
    $("mpSetEntry").value = "free";
    $("mpSetHo5").checked = !!(entry.data && entry.data.globals && entry.data.globals.HO5);
    await Mp.createRoom();
    const me = Mp.me();
    if (me) { const prev = (entry.members || []).find((x) => x.name === me.name); if (prev) { me.ho = prev.ho; Mp._hostPushState(); } }
    Mp._sysChat("セーブ持ち寄り再開の部屋です。メンバーが揃ったら開始してください（セーブ地点から再開します）。");
  },
  hostLoadResume() {
    const entry = Mp.resumeEntry;
    if (!entry) return;
    try { storageSet(SAVE_KEY, JSON.stringify(entry.data)); } catch (e) {}
    Mp.resumeEntry = null;
    if (typeof window.loadSaveGame === "function") window.loadSaveGame();
    this._lastHash = "";
  },

  /* ===== ホスト任意交代 ===== */
  requestHandover() {
    if (Mp.role !== "host") return;
    const guests = Mp.members.filter((x) => !x.isHost && x.state === "on");
    if (!guests.length) { alert("交代できる参加者がいません。"); return; }
    const target = guests[this._handoverTargetIdx++ % guests.length];
    const entry = this.buildEntry("ホスト交代");
    if (!entry) { alert("セーブを作成できませんでした。"); return; }
    Mp._hostSend(target.id, { t: "handoverOffer", entry });
    Mp._sysChat(`${target.name} さんにホスト交代をお願いしました。`);
    if (window.SoundFX) SoundFX.play("select");
  },
  answerHandover(yes) {
    $("mpHandoverModal").style.display = "none";
    const entry = this._pendingHandover;
    this._pendingHandover = null;
    if (Mp.guestConn) Mp.guestConn.send({ t: "handoverResult", ok: yes });
    if (!yes || !entry) return;
    const idx = this.storeToBank(this.HOST_KEY, entry);
    if (window.SoundFX) SoundFX.play("confirm");
    setTimeout(() => { this.startResume(idx, "自ホスト"); }, 100);
  },

  /* ===== ホスト：ゲストからのメッセージ ===== */
  hostOnMsg(m, msg) {
    if (!msg || !msg.t) return;
    if (msg.t === "readyCheck") this._hostReadyAnswer(m, !!msg.ready);
    else if (msg.t === "epBuy") { if (window.MpShop) MpShop.hostBuy(m, msg.ho | 0, String(msg.name || ""), false); }
    else if (msg.t === "epDiscard") { if (window.MpShop) MpShop.hostBuy(m, msg.ho | 0, String(msg.name || ""), true); }
    else if (msg.t === "recAct") {
      if (m.id !== this.leadId) return;
      if (!this.REC_ALLOW.includes(msg.fn)) return;
      const fn = window[msg.fn];
      if (typeof fn === "function") { try { fn(...(msg.args || [])); } catch (e) {} }
      this._lastHash = "";
    } else if (msg.t === "storyPick") {
      if (this._choiceRelayFor === m.id) { this._choiceRelayFor = null; this.applyStoryChoice(msg.i | 0); }
    } else if (msg.t === "storyVotePick") {
      this.recordStoryBallot(m, msg.i | 0);
    } else if (msg.t === "handoverResult") {
      Mp._sysChat(msg.ok ? "ホスト交代が承諾されました。新しいホストの部屋に移ってください。" : "ホスト交代は拒否されました。");
    }
  },

  /* ===== 進行パネル ===== */
  renderFlowPanel() {
    const p = $("mpFlowPanel"); if (!p) return;
    if (!Mp.role || Mp.phase !== "game") { p.style.display = "none"; return; }
    p.style.display = "";
    const leadName = this.leadId === "host" ? "ホスト" : ((Mp.members.find((x) => x.id === this.leadId) || {}).name || "");
    const specN = Mp.specCount();
    $("mpFlowInfo").textContent = `場面：${this.scene === "story" ? "物語" : this.scene === "between" ? "作戦タイム" : this.scene === "map" ? "マップ" : this.scene === "battle" ? "戦闘" : "進行中"}${specN ? ` ／ 👁 ${specN}` : ""}`;
    // ゲーム中の参加リクエスト（途中参加・見学・見学→参加）はフローパネルで承認する
    const gp = $("mpGamePending");
    if (gp) {
      if (Mp.role === "host" && Mp.pending.length) {
        gp.style.display = "";
        gp.innerHTML = Mp.pending.map((pp) => `<div class="small">${pp.name} さん${pp.specJoin ? "（見学→参加）" : pp.spectate ? "（見学）" : "（途中参加）"}の希望 <button type="button" onclick="Mp.approvePending('${pp.id}',true)">承認</button> <button type="button" class="sub" onclick="Mp.approvePending('${pp.id}',false)">拒否</button></div>`).join("");
      } else gp.style.display = "none";
    }
    const sr = $("mpSpecRow");
    if (sr) sr.style.display = Mp.spectator && Mp.settings && Mp.settings.spec === "join" ? "" : "none";
    $("mpLeadInfo").textContent = `回復担当：${leadName}`;
    $("mpSaveBtn").style.display = Mp.role === "host" ? "" : "none";
    $("mpLeadBtn").style.display = Mp.role === "host" ? "" : "none";
    $("mpHandoverBtn").style.display = Mp.role === "host" ? "" : "none";
    const kr = $("mpKickRow");
    if (kr) {
      if (Mp.role === "host") {
        kr.style.display = "";
        const sel = $("mpKickSel");
        const cur = sel.value;
        sel.innerHTML = Mp.members.filter((x) => !x.isHost && x.state === "on").map((x) => `<option value="${x.id}">${Mp.displayName(x) || x.name}</option>`).join("");
        if (cur) sel.value = cur;
      } else kr.style.display = "none";
    }
  },
};
window.MpFlow = MpFlow;

/* ============================================================
   SECTION 19D: MULTIPLAYER EP SHOP （EPショップのHO別購入／Phase 5）
   - スキル一覧にHOごとの購入ボタンを出し、そのHOの担当者だけが押せる。
   - ゲストの購入はホストへ中継し、ホストがそのHOの購入として実行する。
   - NPC担当分はホストが操作する。NPCの方針・お知らせによる購入フローとは別枠の直接購入。
   - 習得枠が埋まっている場合は購入できず、先に破棄する（買い替え確認モーダルは使わない）。
   ============================================================ */
const MpShop = {
  controllerOf(ho) {
    const m = Mp.members.find((x) => x.ho === ho && x.state === "on" && !x.spectator);
    return m && !m.npcTakeover ? m : null;
  },
  canControl(ho) {
    if (!Mp.role) return false;
    if (Mp.role === "host") { const m = this.controllerOf(ho); return !m || !!m.isHost; }
    const me = Mp.me();
    return !!(me && !me.spectator && me.ho === ho && !me.npcTakeover);
  },
  render() {
    if (!Mp.role || Mp.phase !== "game" || typeof S === "undefined" || !S || !S.party) return;
    if (typeof passivesOn !== "function" || !passivesOn()) return;
    const between = $("between"); if (!between || between.classList.contains("hidden")) return;
    let panel = $("mpShopPanel");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "mpShopPanel";
      panel.className = "epshop";
      panel.style.marginTop = "12px";
      const shop = between.querySelector(".epshop");
      if (shop && shop.parentNode) shop.parentNode.insertBefore(panel, shop.nextSibling);
      else between.appendChild(panel);
      panel.addEventListener("click", (e) => {
        const b = e.target && e.target.closest ? e.target.closest("button[data-mpbuy],button[data-mpdisc]") : null;
        if (!b || b.disabled) return;
        if (b.dataset.mpbuy) this.buy(+b.dataset.mpbuy, b.dataset.name);
        else this.discard(+b.dataset.mpdisc, b.dataset.name);
      });
    }
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    let h = `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><b style="font-size:16px">EPショップ（マルチプレイ）</b><span class="small">各HOの購入ボタンは、そのHOの担当者だけが押せます（NPC担当分はホスト）。枠が埋まっているときは先に破棄してください。</span></div>`;
    for (const c of [...S.party].sort((a, b) => a.ho - b.ho)) {
      const ctrl = this.controllerOf(c.ho);
      const mine = this.canControl(c.ho);
      const who = ctrl ? (ctrl.isHost ? "ホスト" : ctrl.name + " さん") : "NPC（ホストが操作）";
      h += `<div style="margin-top:10px"><b>HO${c.ho} ${esc(c.name)}</b> <span class="epbadge">所持EP ${c.ep || 0}</span> <span class="small">習得枠 ${c.passives.length}/2／担当：${esc(who)}${mine ? "" : "（あなたは操作できません）"}</span></div>`;
      h += passivePoolFor(c).map((d) => {
        const owned = c.passives.includes(d.name);
        const capped = passiveCapped(c, d);
        const afford = (c.ep || 0) >= d.price;
        let btn;
        if (owned) btn = `<span class="small" style="color:#8fd694">習得済み</span>` + (mine ? ` <button type="button" class="sub" data-mpdisc="${c.ho}" data-name="${esc(d.name)}">破棄</button>` : "");
        else if (capped) btn = `<span class="small">基礎上限のため購入不可</span>`;
        else if (c.passives.length >= 2) btn = `<span class="small">習得枠がいっぱいです</span>`;
        else btn = `<button type="button" class="sub" data-mpbuy="${c.ho}" data-name="${esc(d.name)}" ${mine && afford ? "" : "disabled"}>${afford ? "購入" : "EP不足"}</button>`;
        return `<div class="eprow"><div class="epinfo"><div style="display:flex;align-items:center;gap:10px"><span style="display:inline-block;width:176px;flex:none"><b>${esc(d.name)}</b></span><span class="epbadge" style="font-size:12px;white-space:nowrap">${d.price}EP</span></div><span class="small">${esc(d.desc)}</span></div><div class="epbtn">${btn}</div></div>`;
      }).join("");
    }
    panel.innerHTML = h;
  },
  buy(ho, name) {
    if (!this.canControl(ho)) return;
    if (window.SoundFX) SoundFX.play("select");
    if (Mp.role === "host") this.hostBuy(Mp.me(), ho, name, false);
    else if (Mp.guestConn) Mp.guestConn.send({ t: "epBuy", ho, name });
  },
  discard(ho, name) {
    if (!this.canControl(ho)) return;
    if (window.SoundFX) SoundFX.play("select");
    if (Mp.role === "host") this.hostBuy(Mp.me(), ho, name, true);
    else if (Mp.guestConn) Mp.guestConn.send({ t: "epDiscard", ho, name });
  },
  hostBuy(sender, ho, name, isDiscard) {
    if (Mp.role !== "host" || typeof S === "undefined" || !S || !S.party) return;
    // 権限確認：ゲストは自分のHOのみ／ホストは自分のHOとNPC担当分のみ
    if (sender && !sender.isHost) { if (sender.spectator || sender.ho !== ho || sender.npcTakeover) return; }
    else if (sender && sender.isHost) { const m = this.controllerOf(ho); if (m && !m.isHost) return; }
    const c = S.party.find((x) => x.ho === ho); if (!c) return;
    const d = typeof passiveDef === "function" ? passiveDef(name) : null; if (!d) return;
    if (isDiscard) {
      if (!c.passives.includes(name)) return;
      const rf = discardPassiveFor(c, name);
      S.recLog.push(`${c.name}（HO${ho}）がパッシブスキル『${name}』を破棄${rf ? `（EP+${rf}払い戻し）` : ""}（EP残り${c.ep}）`);
      if (window.SoundFX) SoundFX.play("cancel");
    } else {
      if (c.passives.includes(name) || c.passives.length >= 2 || (c.ep || 0) < d.price || passiveCapped(c, d) || !passivePoolFor(c).some((x) => x.name === name)) {
        Mp._sysChat(`HO${ho}の『${name}』は購入できませんでした（EP不足・習得枠・基礎上限など）。`);
        return;
      }
      buyPassiveFor(c, d);
      if (window.SoundFX) SoundFX.play("buyPassive");
      S.recLog.push(`${c.name}（HO${ho}）がパッシブスキル『${name}』を購入（EP残り${c.ep}）`);
    }
    if (window.MpFlow) MpFlow._lastHash = "";
    this.render();
  },
};
window.MpShop = MpShop;
/*MP19-END*/
