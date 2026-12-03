// ビルド: src/mp.html と src/section19.js を index.html のマーカー間に差し込む（冪等）
const fs = require("fs");
const path = require("path");
const root = __dirname;
const file = path.join(root, "index.html");
let html = fs.readFileSync(file, "utf8");
const mpHtml = fs.readFileSync(path.join(root, "src/mp.html"), "utf8");
const mpJs = fs.readFileSync(path.join(root, "src/section19.js"), "utf8");

function splice(html, startMark, endMark, content, insertBefore) {
  const si = html.indexOf(startMark), ei = html.indexOf(endMark);
  if (si >= 0 && ei > si) {
    return html.slice(0, si) + content.trim() + html.slice(ei + endMark.length);
  }
  const at = html.indexOf(insertBefore);
  if (at < 0) throw new Error("insert anchor not found: " + insertBefore);
  return html.slice(0, at) + content.trim() + "\n" + html.slice(at);
}

html = splice(html, "<!--MP-HTML-START-->", "<!--MP-HTML-END-->", mpHtml, "</body>");
html = splice(html, "/*MP19-START*/", "/*MP19-END*/", mpJs, "</script>\n<script>/* PWA:");
fs.writeFileSync(file, html);
console.log("built:", html.length, "bytes; MP19 present:", html.includes("SECTION 19: MULTIPLAYER"), "; MP HTML present:", html.includes("mpEntryModal"));
