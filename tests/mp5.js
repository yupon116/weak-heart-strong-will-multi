// mp5.js — 修正依頼（2026-12-04）検証: 部屋コード桁数／立ち絵スタイル／EPショップ中継／認証型の途中参加／見学と匿名仕様
const fs = require("fs");
const { JSDOM } = require("/home/hatch/workspace/weak-heart-game-full/parity_test/node_modules/jsdom");
const html = fs.readFileSync("/home/hatch/workspace/weak-heart-multi/index.html", "utf8");
let okN = 0, ngN = 0;
const chk = (name, cond) => { if (cond) okN++; else ngN++; console.log((cond ? "OK " : "NG ") + name); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, label = "") { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch (e) {} await wait(40); } console.log("  (timeout: " + label + ")"); return false; }

const bus = { hosts: new Map(), seq: 1 };
async function boot(name, extra) {
  const dom = new JSDOM(html, {
    runScripts: "dangerously", url: "http://localhost/",
    beforeParse(w) {
      try { w.localStorage.setItem("whGateUnlocked", "1"); } catch (e) {}
      w.__MP_BUS__ = bus; w.__MP_TRANSPORT__ = "loopback";
      w.URL.createObjectURL = () => "blob:stub"; w.URL.revokeObjectURL = () => {};
      w.prompt = () => "メモ"; w.confirm = () => true;
    },
  });
  await wait(80);
  dom.window.eval(`MpPrefs.save(Object.assign(MpPrefs.load(),{name:${JSON.stringify(name)},transport:"loopback"},${JSON.stringify(extra || {})}))`);
  return dom;
}
async function lobby(hname, gname, gExtra) {
  const host = await boot(hname); const hw = host.window, hd = hw.document;
  await hw.Mp.createRoom();
  const guest = await boot(gname, gExtra); const gw = guest.window, gd = gw.document;
  gd.getElementById("mpJoinCode").value = hw.Mp.code;
  gw.Mp.joinRoom();
  await until(() => gw.Mp.members.length === 2, 8000, "join");
  return { host, guest, hw, hd, gw, gd };
}
async function startGame(ctx) {
  const { hw, hd, gw } = ctx;
  gw.Mp.wish(2); hw.Mp.wish(1);
  await until(() => hw.Mp.members.filter((m) => !m.spectator).every((m) => m.ho !== 0), 8000, "wish");
  for (const w of [gw, hw]) if (!w.Mp.me().spectator && !w.Mp.me().explorerSent) w.Mp.submitExplorer({ name: "探索者" });
  await until(() => hw.Mp.members.filter((m) => !m.spectator).every((m) => m.explorerSent), 8000, "explorer");
  gw.Mp.toggleReady(); hw.Mp.toggleReady();
  await until(() => !hd.getElementById("mpStartBtn").disabled, 8000, "ready");
  hw.Mp.startGame();
  hd.querySelectorAll("#hoGrid .party")[0].click();
  hw.eval("window.__debugUnlocked=true; window.DEBUG=true");
  hw.eval("debugStart(1)");
  await until(() => hw.eval("!!S && !!S.party"), 10000, "gamestart");
}
async function joinAs(hw, name, spectate) {
  const d = await boot(name); const w = d.window, doc = w.document;
  doc.getElementById("mpJoinCode").value = hw.Mp.code;
  if (spectate) doc.getElementById("mpJoinSpec").checked = true;
  w.Mp.joinRoom();
  return { dom: d, w, doc };
}

(async () => {
  // ===== 修正1: 部屋コードの桁数（4桁） =====
  {
    const host = await boot("桁数ホスト"); const hw = host.window, hd = hw.document;
    hd.getElementById("mpSetCodeLen").value = "4";
    await hw.Mp.createRoom();
    chk("部屋コードが4桁で発行される", hw.Mp.code.length === 4);
    const guest = await boot("桁数ゲスト"); const gw = guest.window, gd = gw.document;
    gd.getElementById("mpJoinCode").value = hw.Mp.code;
    gw.Mp.joinRoom();
    chk("4桁コードで参加できる", await until(() => gw.Mp.members.length === 2, 8000, "join4"));
    guest.window.close(); host.window.close();
  }

  // ===== 修正2: 立ち絵を送らない場合の表示（デフォルト選択） =====
  {
    const ctx = await lobby("ホスト", "デフォルト派", { portraitStyle: "default" });
    const { hw, gw } = ctx;
    gw.Mp.wish(2); hw.Mp.wish(1);
    chk("表示スタイル（デフォルト）がホストに伝わる", await until(() => { const m = hw.Mp.members.find((x) => !x.isHost); return m && m.portraitStyle === "default"; }, 8000, "style"));
    await startGame(ctx);
    chk("スナップショットにデフォルト立ち絵マーカーが入る", await until(() => { const p = gw.eval("S && S.portraits"); return p && p[2] && p[2].mpDefault === true && p[2].normal === "portraits/ho2-default.png"; }, 15000, "defmarker"));
    chk("ゲスト側の表示がデフォルト立ち絵になる", await until(() => gw.eval("Portraits.store.byHo[2] && Portraits.store.byHo[2].normal") === "portraits/ho2-default.png", 8000, "defstore"));
    chk("ホスト分はシルエットマーカーになる", (() => { const p = gw.eval("S.portraits[1]"); return !!p && p.mpSilhouette === true; })());
    ctx.guest.window.close(); ctx.host.window.close();
  }

  // ===== 修正4: EPショップのHO別購入と中継 =====
  {
    const ctx = await lobby("ホスト", "ゲスト");
    const { hw, hd, gw, gd } = ctx;
    gw.Mp.wish(2); hw.Mp.wish(1);
    await until(() => hw.Mp.members.every((m) => m.ho !== 0), 8000, "wish4");
    gw.Mp.submitExplorer({ name: "ゲスト探索者" }); hw.Mp.submitExplorer({ name: "ホスト探索者" });
    await until(() => hw.Mp.members.every((m) => m.explorerSent), 8000, "explorer4");
    gw.Mp.toggleReady(); hw.Mp.toggleReady();
    await until(() => !hd.getElementById("mpStartBtn").disabled, 8000, "ready4");
    hw.Mp.startGame();
    hd.getElementById("passiveChk").checked = true;
    hd.querySelectorAll("#hoGrid .party")[0].click();
    hw.eval("window.__debugUnlocked=true; window.DEBUG=true");
    hw.eval("debugStart(1)");
    await until(() => hw.eval("!!S && !!S.party"), 10000, "gamestart4");
    await until(() => gw.MpFlow.scene === "between", 15000, "between4");
    hw.eval("S.party.forEach(c=>{ c.ep=30; }); showBetween('next','');");
    chk("MP用EPショップパネルがホストとゲストに出る", await until(() => !!hd.getElementById("mpShopPanel") && !!gd.getElementById("mpShopPanel"), 10000, "panel"));
    chk("ゲスト画面で他人（HO1）の購入ボタンは押せない", (() => { const b = gd.querySelector('#mpShopPanel button[data-mpbuy="1"]'); return !!b && b.disabled; })());
    chk("ゲスト画面で自分のHO2の購入ボタンが押せる", await until(() => !!gd.querySelector('#mpShopPanel button[data-mpbuy="2"]:not([disabled])'), 10000, "gbtn"));
    const gBtn = gd.querySelector('#mpShopPanel button[data-mpbuy="2"]:not([disabled])');
    const gName = gBtn && gBtn.dataset.name;
    if (gBtn) gBtn.click();
    chk("ゲストの購入がホストで実行される", await until(() => hw.eval(`S.party.find(c=>c.ho===2).passives.includes(${JSON.stringify(gName)})`), 10000, "relaybuy"));
    chk("購入がゲストにも同期される", await until(() => gw.eval(`S.party.find(c=>c.ho===2).passives.includes(${JSON.stringify(gName)})`), 10000, "relaysync"));
    const h1name = hw.eval("passivePoolFor(S.party.find(c=>c.ho===1)).map(d=>d.name).find(n=>!S.party.find(c=>c.ho===1).passives.includes(n))");
    gw.eval(`Mp.guestConn.send({t:'epBuy', ho:1, name:${JSON.stringify(h1name)}})`);
    await wait(500);
    chk("他人のHOへの購入リレーは実行されない", hw.eval(`S.party.find(c=>c.ho===1).passives.includes(${JSON.stringify(h1name)})`) === false);
    const hBtn = hd.querySelector('#mpShopPanel button[data-mpbuy="3"]:not([disabled])');
    chk("ホスト画面でNPC担当HO3の購入ボタンが押せる", !!hBtn);
    const hName = hBtn && hBtn.dataset.name;
    if (hBtn) hBtn.click();
    chk("ホストのNPC分購入が実行される", await until(() => hw.eval(`S.party.find(c=>c.ho===3).passives.includes(${JSON.stringify(hName)})`), 8000, "npcbuy"));
    chk("ホスト画面でゲスト担当HO2の購入ボタンは押せない", (() => { const bs = [...hd.querySelectorAll('#mpShopPanel button[data-mpbuy="2"]')]; return bs.length > 0 && bs.every((b) => b.disabled); })());
    ctx.guest.window.close(); ctx.host.window.close();
  }

  // ===== 修正5: 認証型でも途中参加は承認制で可能 =====
  {
    const host = await boot("承認ホスト"); const hw = host.window, hd = hw.document;
    hd.getElementById("mpSetEntry").value = "approval";
    await hw.Mp.createRoom();
    const guest = await boot("承認ゲスト"); const gw = guest.window, gd = gw.document;
    gd.getElementById("mpJoinCode").value = hw.Mp.code;
    gw.Mp.joinRoom();
    await until(() => hw.Mp.pending.length === 1, 8000, "pend1");
    hw.Mp.approvePending(hw.Mp.pending[0].id, true);
    await until(() => gw.Mp.members.length === 2, 8000, "joinapp");
    const ctx = { hw, hd, gw, gd, host, guest };
    await startGame(ctx);
    await until(() => gw.MpFlow.scene === "between", 15000, "between5");
    const third = await joinAs(hw, "承認途中", false);
    chk("認証型でも途中参加は承認待ちになる", await until(() => hw.Mp.pending.some((p) => p.midJoin), 8000, "midpend"));
    hw.Mp.approvePending(hw.Mp.pending.find((p) => p.midJoin).id, true);
    chk("承認で途中参加できる（HO3引き継ぎ）", await until(() => { const m = third.w.Mp.me(); return third.w.Mp.phase === "game" && m && m.ho === 3; }, 10000, "midapp"));
    third.dom.window.close(); guest.window.close(); host.window.close();
  }

  // ===== 修正6+8: 見学だけ（匿名） =====
  {
    const host = await boot("見学ホスト"); const hw = host.window, hd = hw.document;
    hd.getElementById("mpSetSpec").value = "watch";
    await hw.Mp.createRoom();
    const spec = await joinAs(hw, "見学太郎", true);
    chk("見学者が入れる", await until(() => spec.w.Mp.spectator === true, 8000, "specjoin"));
    const guest = await boot("通常ゲスト"); const gw = guest.window, gd = gw.document;
    gd.getElementById("mpJoinCode").value = hw.Mp.code;
    gw.Mp.joinRoom();
    await until(() => gw.Mp.members.length === 3, 8000, "join3");
    chk("ホストは見学者の名前を把握できる", hw.Mp.members.some((m) => m.spectator && m.name === "見学太郎"));
    chk("他の参加者には見学者の名前が出ない（匿名）", (() => { const m = gw.Mp.members.find((x) => x.spectator); return !!m && m.name === "見学者" && !gd.getElementById("mpMemberList").textContent.includes("見学太郎"); })());
    chk("見学者数が👁で表示される", gd.getElementById("mpRoomInfo").textContent.includes("👁 1"));
    const chatLen = hw.Mp.chat.length;
    spec.doc.getElementById("mpChatInput").value = "見学から失礼します";
    spec.w.Mp.sendChat();
    await wait(400);
    chk("見学だけの形態では見学者はチャットできない", hw.Mp.chat.length === chatLen);
    const ctx = { hw, hd, gw, gd };
    await startGame(ctx);
    chk("見学者はゲーム開始後に待機画面で閲覧できる", await until(() => spec.w.Mp.phase === "game" && !spec.doc.getElementById("mpWait").classList.contains("hidden"), 10000, "specwait"));
    chk("見学者にも場面が同期される", await until(() => spec.w.MpFlow.scene === "between", 15000, "specscene"));
    spec.dom.window.close(); guest.window.close(); host.window.close();
  }

  // ===== 修正6+8: 見学＋チャット可（名前表示） =====
  {
    const host = await boot("見学ホスト2"); const hw = host.window, hd = hw.document;
    hd.getElementById("mpSetSpec").value = "chat";
    await hw.Mp.createRoom();
    const spec = await joinAs(hw, "見学花子", true);
    await until(() => spec.w.Mp.spectator === true, 8000, "specjoin2");
    const guest = await boot("通常ゲスト2"); const gw = guest.window, gd = gw.document;
    gd.getElementById("mpJoinCode").value = hw.Mp.code;
    gw.Mp.joinRoom();
    await until(() => gw.Mp.members.length === 3, 8000, "join3b");
    chk("チャット可形態では見学者の名前が見える", (() => { const m = gw.Mp.members.find((x) => x.spectator); return !!m && m.name === "見学花子"; })());
    spec.doc.getElementById("mpChatInput").value = "見学花子です、よろしく";
    spec.w.Mp.sendChat();
    chk("見学者の発言が名前つきで届く", await until(() => hw.Mp.chat.some((c) => c.name === "見学花子" && (c.text || "").includes("見学花子です")), 8000, "specchat"));
    spec.dom.window.close(); guest.window.close(); host.window.close();
  }

  // ===== 修正6+8: 見学から参加へ移行可（見学中は匿名→移行で名前表示） =====
  {
    const host = await boot("見学ホスト3"); const hw = host.window, hd = hw.document;
    hd.getElementById("mpSetSpec").value = "join";
    await hw.Mp.createRoom();
    const spec = await joinAs(hw, "移行次郎", true);
    await until(() => spec.w.Mp.spectator === true, 8000, "specjoin3");
    const guest = await boot("通常ゲスト3"); const gw = guest.window, gd = gw.document;
    gd.getElementById("mpJoinCode").value = hw.Mp.code;
    gw.Mp.joinRoom();
    await until(() => gw.Mp.members.length === 3, 8000, "join3c");
    chk("参加移行可の形態でも見学中は匿名", (() => { const m = gw.Mp.members.find((x) => x.spectator); return !!m && m.name === "見学者"; })());
    spec.w.Mp.requestSpecJoin();
    chk("参加申請がホストに届く", await until(() => hw.Mp.pending.some((p) => p.specJoin), 8000, "specpend"));
    hw.Mp.approvePending(hw.Mp.pending.find((p) => p.specJoin).id, true);
    chk("承認で見学者がプレイヤーになる", await until(() => spec.w.Mp.spectator === false, 8000, "specjoin4"));
    chk("移行後は名前が表示される", await until(() => { const m = gw.Mp.members.find((x) => x.id === spec.w.Mp.myId); return !!m && m.name === "移行次郎" && !m.spectator; }, 8000, "namevisible"));
    spec.dom.window.close(); guest.window.close(); host.window.close();
  }

  console.log(`RESULT ok=${okN} ng=${ngN}`);
  process.exit(ngN ? 1 : 0);
})().catch((e) => { console.error("ERR", e); process.exit(2); });
