// mp4.js — Phase 4（仕上げ）検証: 通報・退出（ロビー/ゲーム中）、途中参加、立ち絵の任意送信、解散確認文言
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
  await until(() => hw.Mp.members.every((m) => m.ho !== 0), 8000, "wish");
  gw.Mp.submitExplorer({ name: "ゲスト探索者" });
  hw.Mp.submitExplorer({ name: "ホスト探索者" });
  await until(() => hw.Mp.members.every((m) => m.explorerSent), 8000, "explorer");
  gw.Mp.toggleReady(); hw.Mp.toggleReady();
  await until(() => !hd.getElementById("mpStartBtn").disabled, 8000, "ready");
  hw.Mp.startGame();
  hd.querySelectorAll("#hoGrid .party")[0].click();
  hw.eval("window.__debugUnlocked=true; window.DEBUG=true");
  hw.eval("debugStart(1)");
  await until(() => hw.eval("!!S && !!S.party"), 10000, "gamestart");
}

(async () => {
  // ===== 通報・退出（ロビー） =====
  {
    const { host, guest, hw, gw, gd } = await lobby("ホスト", "追放対象");
    const gid = hw.Mp.members.find((m) => !m.isHost).id;
    hw.Mp.kickMember(gid);
    chk("退出させられた本人には「切断されました」だけが出る", await until(() => gd.getElementById("mpKickedModal").style.display === "flex", 8000, "kickedmodal"));
    chk("ホスト側からメンバーが消える", await until(() => hw.Mp.members.length === 1, 8000, "kickremove"));
    gw.Mp.kickedBack();
    chk("タイトルへ戻れる", gw.Mp.role === null);
    guest.window.close(); host.window.close();
  }

  // ===== 通報・退出（ゲーム中）＋ 途中参加 =====
  {
    const ctx = await lobby("ホスト", "ゲスト");
    const { host, guest, hw, gw } = ctx;
    await startGame(ctx);
    await until(() => gw.MpFlow.scene === "between", 15000, "between");
    // 途中参加：自由参加の部屋でもホスト承認を挟み、3人目がNPC枠（HO3）を引き継ぐ
    const third = await boot("途中参加"); const tw = third.window, td = tw.document;
    td.getElementById("mpJoinCode").value = hw.Mp.code;
    tw.Mp.joinRoom();
    chk("途中参加はホストの承認待ちになる", await until(() => hw.Mp.pending.some((p) => p.midJoin), 8000, "midpending"));
    hw.Mp.approvePending(hw.Mp.pending.find((p) => p.midJoin).id, true);
    chk("承認で途中参加がNPC枠を引き継ぐ", await until(() => { const m = tw.Mp.me(); return tw.Mp.phase === "game" && m && m.ho === 3; }, 10000, "midjoin"));
    chk("途中参加がホスト側にも現れる", hw.Mp.members.length === 3);
    chk("途中参加者に場面が同期される", await until(() => tw.MpFlow.scene === "between" && !!tw.eval("S && S.party"), 12000, "midscene"));
    // ゲーム中の通報・退出
    const gid = hw.Mp.members.find((m) => m.name === "ゲスト").id;
    hw.Mp.kickMember(gid);
    chk("ゲーム中：残る側に定型文が出る", await until(() => hw.Mp.chat.some((c) => (c.text || "").includes("ゲスト（HO2）が切断されました。これ以降はNPCが操作します")), 10000, "kicktext"));
    chk("ゲーム中：退出者はNPC引き継ぎになる", await until(() => { const m = hw.Mp.members.find((x) => x.id === gid); return m && m.state === "off"; }, 8000, "kicknpc"));
    third.window.close(); guest.window.close(); host.window.close();
  }

  // ===== 立ち絵の任意送信 =====
  {
    const ctx = await lobby("ホスト", "絵あり", { sendPortrait: true });
    const { host, guest, hw, gw } = ctx;
    gw.eval("Portraits.store.byHo[2] = { normal: 'data:TESTPORTRAIT' };");
    gw.Mp.wish(2); hw.Mp.wish(1);
    chk("送信オンの参加者の立ち絵がホストに届く", await until(() => { const m = hw.Mp.members.find((x) => !x.isHost); return m && m.portraitOn && hw.Mp._portraits[m.id] && hw.Mp._portraits[m.id].normal === "data:TESTPORTRAIT"; }, 10000, "portraitrecv"));
    gw.Mp.submitExplorer({ name: "絵あり探索者" });
    hw.Mp.submitExplorer({ name: "ホスト探索者" });
    await until(() => hw.Mp.members.every((m) => m.explorerSent), 8000, "explorer2");
    gw.Mp.toggleReady(); hw.Mp.toggleReady();
    await until(() => !ctx.hd.getElementById("mpStartBtn").disabled, 8000, "ready2");
    hw.Mp.startGame();
    ctx.hd.querySelectorAll("#hoGrid .party")[0].click();
    hw.eval("window.__debugUnlocked=true; window.DEBUG=true");
    hw.eval("debugStart(1)");
    chk("スナップショットに送信された立ち絵が入る", await until(() => { const p = gw.eval("S && S.portraits"); return p && p[2] && p[2].normal === "data:TESTPORTRAIT"; }, 15000, "portraitsnap"));
    chk("送信していないホストの分はシルエット表示（mpSilhouette）になる", (() => { const p = gw.eval("S.portraits[1]"); return !!p && p.mpSilhouette === true; })());
    guest.window.close(); host.window.close();
  }

  console.log(`RESULT ok=${okN} ng=${ngN}`);
  process.exit(ngN ? 1 : 0);
})().catch((e) => { console.error("ERR", e); process.exit(2); });
