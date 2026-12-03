// mp3.js — Phase 3（物語・作戦タイム同期）検証: 場面同期/回復担当/セーブ配布・節目/突入確認/物語同期/帰還投票/終了フラグ/ホスト交代
const fs = require("fs");
const { JSDOM } = require("/home/hatch/workspace/weak-heart-game-full/parity_test/node_modules/jsdom");
const html = fs.readFileSync("/home/hatch/workspace/weak-heart-multi/index.html", "utf8");
let okN = 0, ngN = 0;
const chk = (name, cond) => { if (cond) okN++; else ngN++; console.log((cond ? "OK " : "NG ") + name); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, label = "") { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch (e) {} await wait(40); } console.log("  (timeout: " + label + ")"); return false; }

const bus = { hosts: new Map(), seq: 1 };
async function boot(name) {
  const dom = new JSDOM(html, {
    runScripts: "dangerously", url: "http://localhost/",
    beforeParse(w) {
      try { w.localStorage.setItem("whGateUnlocked", "1"); } catch (e) {}
      w.__MP_BUS__ = bus; w.__MP_TRANSPORT__ = "loopback";
      w.URL.createObjectURL = () => "blob:stub"; w.URL.revokeObjectURL = () => {};
      w.prompt = () => "テストメモ"; w.confirm = () => true;
    },
  });
  await wait(80);
  dom.window.eval(`MpPrefs.save(Object.assign(MpPrefs.load(),{name:${JSON.stringify(name)},transport:"loopback"}))`);
  return dom;
}
async function lobbyAndGame(hname, gname) {
  const host = await boot(hname); const hw = host.window, hd = hw.document;
  await hw.Mp.createRoom();
  const guest = await boot(gname); const gw = guest.window, gd = gw.document;
  gd.getElementById("mpJoinCode").value = hw.Mp.code;
  gw.Mp.joinRoom();
  await until(() => gw.Mp.members.length === 2, 8000, "join");
  gw.Mp.wish(2); hw.Mp.wish(1);
  await until(() => hw.Mp.members.every((m) => m.ho !== 0), 8000, "wish");
  gw.Mp.submitExplorer({ name: "ゲスト探索者", stats: { STR: 9, CON: 14, POW: 13, DEX: 12, APP: 10, SIZ: 12, INT: 12, EDU: 12 } });
  hw.Mp.submitExplorer({ name: "ホスト探索者" });
  await until(() => hw.Mp.members.every((m) => m.explorerSent), 8000, "explorer");
  gw.Mp.toggleReady(); hw.Mp.toggleReady();
  await until(() => !hd.getElementById("mpStartBtn").disabled, 8000, "ready");
  hw.Mp.startGame();
  hd.querySelectorAll("#hoGrid .party")[0].click();
  hw.eval("window.__debugUnlocked=true; window.DEBUG=true");
  hw.eval("debugStart(1)");
  await until(() => hw.eval("!!S && !!S.party"), 10000, "gamestart");
  return { host, guest, hw, hd, gw, gd };
}
const findBtn = (doc, frag) => [...doc.querySelectorAll("#between button")].find((b) => (b.getAttribute("onclick") || "").includes(frag));

(async () => {
  const { host, guest, hw, hd, gw, gd } = await lobbyAndGame("ホスト", "ゲスト");

  // ===== 作戦タイムの場面同期 =====
  chk("作戦タイムがゲストに同期される", await until(() => gw.MpFlow.scene === "between" && !gd.getElementById("between").classList.contains("hidden"), 12000, "between-sync"));
  hw.eval("S.inv.kit = 1; S.useKit = false; showBetween('next','');");
  await wait(700); // 場面ハッシュ変化で再送される
  const kitBtn = () => findBtn(gd, "useBetween('kitToggle'");
  chk("ゲストの作戦タイムにキット切替ボタンがある", await until(() => !!kitBtn(), 10000, "kitbtn"));
  // 担当でないゲストは操作できない
  if (kitBtn()) kitBtn().click();
  await wait(400);
  chk("回復担当でないゲストの操作はホストに届かない", hw.eval("S.useKit") === false);
  // ホストがゲストを回復担当に指名 → 中継される
  hw.MpFlow.cycleLead();
  chk("回復担当の指名がゲストに伝わる", await until(() => gw.MpFlow.leadId === gw.Mp.myId, 8000, "lead"));
  if (kitBtn()) kitBtn().click();
  chk("回復担当の操作がホストで実行される（キット併用ON）", await until(() => hw.eval("S.useKit") === true, 10000, "recact"));

  // ===== セーブ配布 =====
  hw.MpFlow.hostSave(0);
  chk("セーブ配布でゲストに受け取り確認が出る", await until(() => gd.getElementById("mpSaveOfferModal").style.display === "flex", 10000, "saveoffer"));
  gw.MpFlow.answerSaveOffer(true);
  const gBank = gw.MpFlow.loadBank(gw.MpFlow.GUEST_KEY).filter(Boolean);
  chk("ゲストの参加セーブ枠に保存される", gBank.length === 1 && gBank[0].memo === "テストメモ");
  chk("セーブにセッションID・進行度・参加者とHOが記録される", gBank.length === 1 && gBank[0].sessionId === hw.Mp.sessionId && !!gBank[0].progress && gBank[0].members.some((m) => m.name === "ゲスト" && m.ho === 2));
  // 節目オートセーブ
  hw.eval("MpFlow._autoSaved = {}; S.battleIdx = 3; showBetween('next','');");
  chk("節目オートセーブがゲストのオート枠に届く", await until(() => { const a = gw.MpFlow.loadBank(gw.MpFlow.AUTO_KEY); return a[0] && a[0].memo === "オートセーブ"; }, 10000, "autosave"));

  // ===== 作戦タイム内の準備確認 → 突入 → 部屋選択で即戦闘 =====
  hw.eval("showMap()");
  chk("マップへ進む前に作戦タイムで準備確認が出る", await until(() => hd.getElementById("mpReadyModal").style.display === "flex" && gd.getElementById("mpReadyModal").style.display === "flex", 10000, "readycheck"));
  chk("未回答では突入ボタンが押せない", hd.getElementById("mpEnterBtn").disabled === true);
  gw.MpFlow.answerReady(true);
  hw.MpFlow.answerReady(true);
  chk("全員準備完了で突入できる", await until(() => hd.getElementById("mpEnterBtn").disabled === false, 8000, "allready"));
  hw.MpFlow.enterRoom();
  chk("突入でマップが開きゲストに同期される", await until(() => gw.MpFlow.scene === "map", 10000, "mapsync"));
  hw.eval("startRoom(2)");
  chk("確認済みなら部屋選択で即戦闘が始まりゲストに同期される", await until(() => gw.MpBattle.guestActive === true, 15000, "enter"));
  hw.eval("debugKill()");
  await until(() => gw.MpBattle.guestActive === false, 12000, "battleend");

  // ===== 物語同期 =====
  hw.eval("storyBegin();");
  chk("物語がゲストに同期される", await until(() => gw.MpFlow.scene === "story" && gw.eval("S.story && S.story.block") === "intro", 12000, "storysync"));
  hw.eval("Story.next(); Story.next(); Story.next();");
  const hostLine = await until(() => hw.eval("S.story.line") >= 3, 5000, "hostline");
  chk("ホストのテキスト送りがゲストに反映される", hostLine && await until(() => gw.eval("S.story.line") === hw.eval("S.story.line"), 10000, "storyline"));
  const gLine = gw.eval("S.story.line");
  gw.eval("Story.next();");
  await wait(300);
  chk("ゲストはテキストを送れない", gw.eval("S.story.line") === gLine);
  hw.eval("window.__confirmResult = false;"); hw.confirm = () => hw.__confirmResult;
  hw.eval("Story.skip();");
  chk("スキップは確認で止められる", hw.eval("S.story.block") === "intro");
  hw.__confirmResult = true;
  for (let i = 0; i < 8; i++) { hw.eval("Story.skip();"); await wait(150); if (hw.eval("S.story.block") !== "intro") break; }
  chk("確認するとスキップできる", hw.eval("S.story.block") !== "intro");

  // ===== 帰還の投票 → エンディング → 終了フラグ =====
  hw.eval("showMap()");
  await until(() => gw.MpFlow.scene === "map", 10000, "map2");
  gw.eval("askReturnHome()");
  chk("帰還の提案が投票になる", await until(() => !!hw.MpBattle.prop && hw.MpBattle.prop.kind === "returnHome", 10000, "returnprop"));
  hw.MpBattle.castVote(true);
  chk("可決で帰還（エンディング）が実行される", await until(() => hw.MpFlow.finishedList().includes(hw.Mp.sessionId), 12000, "returnexec"));
  chk("終了フラグがホストとゲストに付く", await until(() => gw.MpFlow.finishedList().includes(hw.Mp.sessionId), 8000, "finished"));
  chk("配布済みセーブが終了扱いになる", gw.MpFlow.isFinished(gBank[0]) === true);
  guest.window.close(); host.window.close();

  // ===== ホスト任意交代（新しい組で） =====
  const s2 = await lobbyAndGame("旧ホスト", "新ホスト");
  s2.hw.MpFlow.requestHandover();
  chk("交代のお願いがゲストに届く", await until(() => s2.gd.getElementById("mpHandoverModal").style.display === "flex", 10000, "handover-offer"));
  const oldSession = s2.hw.Mp.sessionId;
  await s2.gw.MpFlow.answerHandover(true);
  chk("承諾したゲストが新しいホストとして部屋を作る", await until(() => s2.gw.Mp.role === "host" && !!s2.gw.Mp.code, 12000, "handover-newroom"));
  chk("セッションIDが引き継がれる", s2.gw.Mp.sessionId === oldSession);
  s2.guest.window.close(); s2.host.window.close();

  console.log(`RESULT ok=${okN} ng=${ngN}`);
  process.exit(ngN ? 1 : 0);
})().catch((e) => { console.error("ERR", e); process.exit(2); });
