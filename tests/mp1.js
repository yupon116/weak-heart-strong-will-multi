// mp1.js — Phase 1（接続基盤）検証: ロビー/参加方式/HOダイスバトル/準備完了/チャット/バージョン照合
const fs = require("fs");
const { JSDOM } = require("/home/hatch/workspace/weak-heart-game-full/parity_test/node_modules/jsdom");
const html = fs.readFileSync("/home/hatch/workspace/weak-heart-multi/index.html", "utf8");
let okN = 0, ngN = 0;
const chk = (name, cond) => { if (cond) okN++; else ngN++; console.log((cond ? "OK " : "NG ") + name); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(25); } return fn(); }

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
  const w = dom.window;
  await wait(80);
  w.eval(`MpPrefs.save(Object.assign(MpPrefs.load(),{name:${JSON.stringify(name)},transport:"loopback"}))`);
  return dom;
}
async function makeHost(name, opts = {}) {
  const dom = await boot(name); const w = dom.window, d = w.document;
  d.getElementById("mpSetMax").value = String(opts.max || 4);
  d.getElementById("mpSetEntry").value = opts.entry || "free";
  if (opts.entry === "password") { w.Mp.entryChanged(); d.getElementById("mpSetPass").value = opts.pass || "1234"; }
  await w.Mp.createRoom();
  return dom;
}
async function makeGuest(name, code, pass) {
  const dom = await boot(name); const w = dom.window, d = w.document;
  d.getElementById("mpJoinCode").value = code;
  if (pass) d.getElementById("mpJoinPass").value = pass;
  w.Mp.joinRoom();
  return dom;
}

(async () => {
  // ===== 起動・入口 =====
  const host = await makeHost("ホスト太郎");
  const hw = host.window, hd = hw.document;
  chk("MP_VERSION 定数がある", hw.MP_VERSION === "mp-1.0.0");
  chk("タイトルにマルチプレイ入口ボタンがある", !!hd.querySelector('button[onclick="Mp.openEntry()"]'));
  chk("ホスト: 部屋コード（6桁）が発行される", /^[A-Z0-9]{6}$/.test(hw.Mp.code));
  chk("ホスト: ロビーが表示され自分がメンバーにいる", !hd.getElementById("mpLobby").classList.contains("hidden") && hw.Mp.members.length === 1 && hw.Mp.members[0].isHost);

  // ===== 自由参加 =====
  const g1 = await makeGuest("ゲスト花子", hw.Mp.code);
  const g1w = g1.window, g1d = g1w.document;
  chk("ゲスト: 自由参加でロビーに入れる", await until(() => g1w.Mp.members.length === 2));
  chk("ホスト側にもゲストが見える", hw.Mp.members.length === 2 && hw.Mp.members.some((m) => m.name === "ゲスト花子"));
  chk("ゲスト: 接続状態が「接続中」表示", g1d.getElementById("mpMemberList").textContent.includes("接続中"));

  // ===== HO希望とダイスバトル =====
  g1w.Mp.wish(2);
  chk("ゲストのHO2希望が反映される", await until(() => hw.Mp.members.find((m) => m.name === "ゲスト花子").ho === 2));
  hw.Mp.wish(2); // ホストもHO2を希望 → ダイスバトル
  await wait(60);
  const hos = hw.Mp.members.map((m) => m.ho);
  chk("ダイスバトル: HO2はどちらか1人だけ、もう1人は未定に戻る", hos.filter((h) => h === 2).length === 1 && hos.filter((h) => h === 0).length === 1);
  chk("ダイスバトルの経過が記録される", hw.Mp._diceLog.length === 1 && hw.Mp._diceLog[0].includes("ダイスバトル"));
  // 空いているHOはそのまま決まる
  const loser = hw.Mp.members.find((m) => m.ho === 0);
  if (loser.isHost) hw.Mp.wish(3); else g1w.Mp.wish(3);
  chk("空きHOへの希望は即決定", await until(() => hw.Mp.members.every((m) => m.ho !== 0)));

  // ===== 準備完了制（探索者の送信が前提） =====
  chk("開始ボタンは全員未完了なら押せない", hd.getElementById("mpStartBtn").disabled === true);
  g1w.Mp.toggleReady();
  await wait(60);
  chk("探索者未送信では準備完了にできない", hw.Mp.members.find((m) => m.name === "ゲスト花子").ready === false);
  g1w.Mp.submitExplorer({ name: "探索者花子", stats: { STR: 10, CON: 12, POW: 12, DEX: 12, APP: 10, SIZ: 11, INT: 12, EDU: 12 } });
  hw.Mp.submitExplorer({ name: "探索者太郎", stats: { STR: 11, CON: 11, POW: 11, DEX: 11, APP: 11, SIZ: 11, INT: 11, EDU: 11 } });
  chk("探索者の送信がホストに届く", await until(() => hw.Mp.members.every((m) => m.explorerSent)));
  g1w.Mp.toggleReady();
  await until(() => hw.Mp.members.find((m) => m.name === "ゲスト花子").ready);
  chk("ゲスト完了でもホスト未完了なら開始できない", hd.getElementById("mpStartBtn").disabled === true);
  hw.Mp.toggleReady();
  await wait(40);
  chk("全員完了で開始ボタンが有効になる", hd.getElementById("mpStartBtn").disabled === false);

  // ===== チャット =====
  g1w.document.getElementById("mpChatInput").value = "こんにちは、よろしく！";
  g1w.Mp.sendChat();
  chk("ゲストのチャットがホストに届く", await until(() => hw.Mp.chat.some((c) => c.text.includes("こんにちは"))));
  hd.getElementById("mpChatInput").value = "こちらこそ！";
  hw.Mp.sendChat();
  chk("ホストのチャットがゲストに届く", await until(() => g1w.Mp.chat.some((c) => c.text.includes("こちらこそ"))));
  chk("チャット通知設定が保存される", (() => { g1w.Mp.setChatSound(false); return g1w.MpPrefs.load().chatSound === false; })());

  // ===== 開始（Phase 1境界: ゲストは待機画面へ） =====
  hw.Mp.startGame();
  chk("開始でゲストが待機画面に移る", await until(() => g1w.Mp.phase === "game" && !g1d.getElementById("mpWait").classList.contains("hidden")));
  g1.window.close(); host.window.close();

  // ===== パスワード式 =====
  const host2 = await makeHost("主催B", { entry: "password", pass: "9876" });
  const h2w = host2.window;
  const gBad = await makeGuest("悪い子", h2w.Mp.code, "0000");
  chk("パスワード違いは拒否される", await until(() => gBad.window.document.getElementById("mpJoinErr").textContent.includes("パスワードが違います")));
  const gOk = await makeGuest("良い子", h2w.Mp.code, "9876");
  chk("正しいパスワードで入れる", await until(() => gOk.window.Mp.members.length === 2));
  gBad.window.close(); gOk.window.close(); host2.window.close();

  // ===== 認証型 =====
  const host3 = await makeHost("主催C", { entry: "approval" });
  const h3w = host3.window, h3d = h3w.document;
  const gP = await makeGuest("承認待ち子", h3w.Mp.code);
  chk("認証型: ゲストは承認待ち表示になる", await until(() => gP.window.document.getElementById("mpJoinWait").style.display !== "none"));
  chk("認証型: ホストにリクエストが届く", await until(() => h3w.Mp.pending.length === 1));
  h3w.Mp.approvePending(h3w.Mp.pending[0].id, false);
  chk("認証型: 拒否するとゲストに伝わる", await until(() => gP.window.document.getElementById("mpJoinErr").textContent.includes("承認されませんでした")));
  const gP2 = await makeGuest("承認された子", h3w.Mp.code);
  await until(() => h3w.Mp.pending.length === 1);
  h3w.Mp.approvePending(h3w.Mp.pending[0].id, true);
  chk("認証型: 承認するとメンバーになる", await until(() => gP2.window.Mp.members.length === 2));
  gP.window.close(); gP2.window.close(); host3.window.close();

  // ===== バージョン不一致・満員（生ジョインで検証） =====
  const host4 = await makeHost("主催D", { max: 2 });
  const h4w = host4.window;
  const rawJoin = async (ver) => {
    const conn = await h4w.MpLoopback.join(h4w.Mp.code);
    return new Promise((res) => { conn.onMessage((m) => { if (m.t === "joinResult") res(m); }); conn.send({ t: "join", name: "生", ver, pass: "" }); });
  };
  const badVer = await rawJoin("mp-0.0.0");
  chk("バージョン不一致は reason=version で拒否", badVer.ok === false && badVer.reason === "version");
  const okA = await rawJoin(h4w.MP_VERSION);
  chk("同バージョンは参加できる（2人目で満員）", okA.ok === true);
  const full = await rawJoin(h4w.MP_VERSION);
  chk("満員は reason=full で拒否", full.ok === false && full.reason === "full");
  host4.window.close();

  console.log(`RESULT ok=${okN} ng=${ngN}`);
  process.exit(ngN ? 1 : 0);
})().catch((e) => { console.error("ERR", e); process.exit(2); });
