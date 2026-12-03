// mp6.js — 修正7（探索者は各自の端末で作成・読み込み→ホストへ送信）検証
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

(async () => {
  const host = await boot("ホスト"); const hw = host.window, hd = hw.document;
  await hw.Mp.createRoom();
  const guest = await boot("ゲスト"); const gw = guest.window, gd = gw.document;
  gd.getElementById("mpJoinCode").value = hw.Mp.code;
  gw.Mp.joinRoom();
  await until(() => gw.Mp.members.length === 2, 8000, "join");
  gw.Mp.wish(2); hw.Mp.wish(1);
  await until(() => hw.Mp.members.every((m) => m.ho !== 0), 8000, "wish");

  // 未送信では準備完了にできない（ホスト自身も）
  hw.Mp.toggleReady();
  chk("ホストも探索者未送信では準備完了にできない", hw.Mp.me().ready === false);
  gw.Mp.toggleReady();
  await wait(200);
  chk("ゲストも探索者未送信では準備完了にできない", hw.Mp.members.find((m) => !m.isHost).ready === false);

  // ゲストが自分の端末で作成画面を開く
  gw.Mp.openExplorer();
  chk("探索者作成画面が開きロビーが隠れる", !gd.getElementById("setup").classList.contains("hidden") && gd.getElementById("mpLobby").classList.contains("hidden"));
  chk("作成バーが出て開始ボタンが隠れる", gd.getElementById("mpExplorerBar").style.display !== "none" && gd.getElementById("startBtn").style.display === "none");
  chk("ゲストはゲーム設定（特殊スキル等）を触れない", gd.getElementById("specialChk").disabled === true);
  gd.getElementById("pName").value = "端末作成の探索者";
  gd.getElementById("st_CON").value = "15";
  gd.getElementById("st_SIZ").value = "13";
  gd.getElementById("slot1").value = "weapon";
  gd.getElementById("weaponSel").value = "knife";
  gw.Mp.submitExplorerFromForm();
  chk("送信でロビーに戻る", await until(() => !gd.getElementById("mpLobby").classList.contains("hidden"), 5000, "backlobby"));
  chk("ゲストの送信がホストに届く", await until(() => { const m = hw.Mp.members.find((x) => !x.isHost); return m && m.explorerSent; }, 8000, "sent"));

  // ホストは自分の分を送信してから準備完了
  hw.Mp.submitExplorer({ name: "ホスト側データ" });
  gw.Mp.toggleReady(); hw.Mp.toggleReady();
  await until(() => !hd.getElementById("mpStartBtn").disabled, 8000, "ready");
  hw.Mp.startGame();
  // ホスト自身の探索者は、ホスト端末のセットアップ画面の入力で作られる
  hd.getElementById("pName").value = "ホスト端末の探索者";
  hd.querySelectorAll("#hoGrid .party")[0].click();
  hw.eval("window.__debugUnlocked=true; window.DEBUG=true");
  hw.eval("debugStart(1)");
  await until(() => hw.eval("!!S && !!S.party"), 10000, "gamestart");

  chk("ゲストの探索者がホストのゲームに反映される（名前）", hw.eval("S.party.find(c=>c.ho===2).name") === "端末作成の探索者");
  chk("ゲストの探索者が反映される（能力値とHP最大値）", hw.eval("S.party.find(c=>c.ho===2).stats.CON") === 15 && hw.eval("S.party.find(c=>c.ho===2).hpMax") === 42);
  chk("ゲストの探索者が反映される（武器）", hw.eval("S.party.find(c=>c.ho===2).weaponKey") === "knife");
  chk("ホストの探索者はホスト端末の入力で作られる", hw.eval("S.party.find(c=>c.ho===1).name") === "ホスト端末の探索者");
  chk("NPC枠は従来生成のまま（送信データを使わない）", !["端末作成の探索者", "ホスト端末の探索者", "ホスト側データ"].includes(hw.eval("S.party.find(c=>c.ho===3).name")));
  chk("ゲスト側にも自分の探索者が同期される", await until(() => gw.eval("S && S.party && S.party.find(c=>c.ho===2).name") === "端末作成の探索者", 15000, "syncname"));

  guest.window.close(); host.window.close();
  console.log(`RESULT ok=${okN} ng=${ngN}`);
  process.exit(ngN ? 1 : 0);
})().catch((e) => { console.error("ERR", e); process.exit(2); });
