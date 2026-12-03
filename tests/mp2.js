// mp2.js — Phase 2（戦闘同期）検証: スナップショット同期/ゲスト入力/タイマーとNPC化・復帰/投票/BGM同期/相談権限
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
    },
  });
  await wait(80);
  dom.window.eval(`MpPrefs.save(Object.assign(MpPrefs.load(),{name:${JSON.stringify(name)},transport:"loopback"}))`);
  return dom;
}

(async () => {
  // ===== ロビー =====
  const host = await boot("ホスト"); const hw = host.window, hd = hw.document;
  await hw.Mp.createRoom();
  const guest = await boot("ゲスト"); const gw = guest.window, gd = gw.document;
  gd.getElementById("mpJoinCode").value = hw.Mp.code;
  gw.Mp.joinRoom();
  chk("ゲスト参加", await until(() => gw.Mp.members.length === 2, 5000, "join"));
  gw.Mp.wish(2); hw.Mp.wish(1);
  await until(() => hw.Mp.members.every((m) => m.ho !== 0), 5000, "wish");
  gw.Mp.submitExplorer({ name: "ゲスト探索者" });
  hw.Mp.submitExplorer({ name: "ホスト探索者" });
  await until(() => hw.Mp.members.every((m) => m.explorerSent), 5000, "explorer");
  gw.Mp.toggleReady(); hw.Mp.toggleReady();
  await until(() => !hd.getElementById("mpStartBtn").disabled, 5000, "ready");
  hw.Mp.startGame();
  chk("開始でホストはセットアップへ、ゲストは待機画面へ", await until(() => !hd.getElementById("setup").classList.contains("hidden") && gw.Mp.phase === "game", 5000, "start"));

  // ===== ホスト側でゲーム開始（HO1プレイヤー） =====
  hd.querySelectorAll("#hoGrid .party")[0].click();
  hw.eval("window.__debugUnlocked=true; window.DEBUG=true");
  hw.eval("debugStart(1)");
  await wait(150);
  chk("ホストのゲームが始まった", await until(() => hw.eval("!!S && !!S.party"), 8000, "gamestart"));
  // 行動順を固定: HO2（ゲスト）を最速、敵を最遅に。乱数は中央値で固定
  hw.eval("Math.random=()=>0.5; BATTLES[1].enemies.forEach(e=>e.dex=1); BATTLES[2].enemies.forEach(e=>e.dex=1); S.party.forEach(c=>{ c.stats.DEX = c.ho===2?30:10; });");
  // 作戦会議が出たら閉じる係
  const dismisser = setInterval(() => { const cc = hd.getElementById("consultCard"); if (cc && !cc.classList.contains("hidden")) { const rb = hd.getElementById("resumeBtn"); if (rb) rb.click(); } }, 250);

  // ===== 戦闘開始と相談権限 =====
  hw.eval("if(S.story) S.story.phase='battle'; S.over=false; startBattle(1);");
  chk("戦闘開始でゲストに戦闘画面が同期される", await until(() => gw.eval("!!S && !!S.party && S.party.length>=4") && gw.MpBattle.guestActive, 10000, "battlestart"));
  // ホストの作戦会議（ラウンド開始）で権限を確認
  const consultSeen = await until(() => !hd.getElementById("consultCard").classList.contains("hidden"), 8000, "consult");
  if (consultSeen) {
    hw.MpBattle.applyConsultPermissions();
    chk("相談権限: ゲスト担当HO2の方針セレクトはホストでも変更不可", hd.getElementById("plan_2") && hd.getElementById("plan_2").disabled === true);
    chk("相談権限: NPC担当HO3の方針はホストが変更できる", hd.getElementById("plan_3") && hd.getElementById("plan_3").disabled === false);
    chk("相談権限: ゲスト担当HO2の庇うはホストでも変更不可", hd.getElementById("cover_2") && hd.getElementById("cover_2").disabled === true);
  } else chk("相談権限: 作戦会議が開く", false);

  // ===== ゲストのターンと入力 =====
  chk("ゲスト（HO2）のターンが来る", await until(() => gw.MpBattle.guestTurn === true, 20000, "guestturn"));
  const eHpBefore = hw.eval("S.enemies.reduce((a,e)=>a+Math.max(0,e.hp),0)");
  const wBtn = gd.querySelector('#actionCard button[data-act="weapon"]');
  chk("ゲストの画面に通常攻撃ボタンがある", !!wBtn);
  if (wBtn) wBtn.click();
  gd.getElementById("doActionBtn").click(); // 捕捉されてホストへ送られる
  chk("ゲストの攻撃がホストで実行され敵HPが減る", await until(() => hw.eval("S.enemies.reduce((a,e)=>a+Math.max(0,e.hp),0)") < eHpBefore, 15000, "guestact"));
  chk("実行後の状態がゲストにも同期される", await until(() => gw.eval("S.enemies.reduce((a,e)=>a+Math.max(0,e.hp),0)") === hw.eval("S.enemies.reduce((a,e)=>a+Math.max(0,e.hp),0)"), 8000, "sync"));

  // ===== 戦闘終了 → 次の戦闘でタイマー/NPC化 =====
  hw.eval("debugKill()");
  chk("戦闘終了がゲストに伝わる", await until(() => gw.MpBattle.guestActive === false, 10000, "battleend"));
  hw.eval("if(S.story) S.story.phase='battle'; S.over=false; S.party.forEach(c=>{ c.hp=c.hpMax; c.down=false; c.dead=false; }); startBattle(2);");
  chk("2戦目: ゲストのターンが来る", await until(() => gw.MpBattle.guestTurn === true, 25000, "guestturn2"));
  // 制限時間を過ぎたことにする → ホストに確認が出る
  hw.eval("MpBattle.awaiting.deadline = Date.now()-1;");
  chk("時間切れでホストにNPC化の確認が出る", await until(() => hd.getElementById("mpNpcModal").style.display === "flex", 8000, "npcmodal"));
  hw.MpBattle.answerNpcPrompt(false); // いいえ → もう一度待つ
  chk("いいえの後はタイマーが再開する", hw.MpBattle.awaiting && hw.MpBattle.awaiting.timeouts === 1 && hw.MpBattle.awaiting.paused === false);
  hw.eval("MpBattle.awaiting.deadline = Date.now()-1;");
  chk("2回連続の時間切れで自動NPC化される", await until(() => { const m = hw.Mp.members.find((x) => x.ho === 2); return m && m.npcTakeover === true; }, 8000, "autonpc"));
  chk("NPC化がゲストに通知され復帰ボタンが出る", await until(() => gw.MpBattle.npcFlags[2] === true && gd.getElementById("mpReturnBtn").style.display !== "none", 8000, "npcnotify"));
  gw.MpBattle.requestReturn();
  chk("復帰ボタンでNPC化が解除されホストに伝わる", await until(() => { const m = hw.Mp.members.find((x) => x.ho === 2); return m && m.npcTakeover === false && gw.MpBattle.npcFlags[2] === false; }, 8000, "return"));

  // ===== 投票（全体指示） =====
  gw.MpBattle.propose({ kind: "global", value: "allout", label: "全体指示を「全力で攻撃」に変更" });
  chk("ゲストの提案が投票になる", await until(() => !!hw.MpBattle.prop, 8000, "propose"));
  hw.MpBattle.castVote(true);
  chk("全員賛成で全体指示が変わる", await until(() => hw.eval("S.globalOrder") === "allout", 8000, "vote"));

  // ===== BGM同期 =====
  await hw.eval("Bgm.play('f1')");
  chk("ホストのBGMがゲストに同期される", await until(() => gw.eval("Bgm.current()") === "f1", 8000, "bgm"));

  clearInterval(dismisser);
  guest.window.close(); host.window.close();
  console.log(`RESULT ok=${okN} ng=${ngN}`);
  process.exit(ngN ? 1 : 0);
})().catch((e) => { console.error("ERR", e); process.exit(2); });
