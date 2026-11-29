#!/usr/bin/env node
/*
 * csv2dash.js — 学情复盘大屏生成器（Node 零依赖）
 *
 * 用法:
 *   node csv2dash.js <学情CSV路径> [输出HTML路径]
 *   默认输出: <CSV同目录>\学情复盘大屏.html
 *
 * 适配 xiaoshu-server.js 的 /api/export-csv 导出格式:
 *   姓名,状态,当前进度,提示,答案,失败,完成,交互次数,独立度,准确度,推进度,综合评分,活跃占比,最终ORP,最终稀释比,自评等级,最后活跃
 * 列名自适应: 有「最终ORP」列且非全空 → 自动加 ORP 图表区块
 * 依赖: 同目录 echarts.min.js (可选, 缺失时降级为纯CSS图表)
 */
'use strict';
const fs = require('fs');
const path = require('path');

// ---------- 1. CSV 解析 ----------
function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) throw new Error('CSV 至少需要表头+1行数据');
  const parseLine = (line) => {
    const out = []; let cur = ''; let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const headers = parseLine(lines[0]).map(h => h.trim());
  const rows = lines.slice(1).map(parseLine);
  return { headers, rows };
}

function colIdx(headers, name) {
  return headers.findIndex(h => h === name);
}

function num(v) {
  if (v == null) return NaN;
  const n = parseFloat(String(v).replace(/%/g, ''));
  return n;
}

// ---------- 2. 统计 ----------
function buildStats({ headers, rows }) {
  const iName = colIdx(headers, '姓名');
  const iStatus = colIdx(headers, '状态');
  const iHints = colIdx(headers, '提示');
  const iAnswers = colIdx(headers, '答案');
  const iErrors = colIdx(headers, '失败');
  const iInteract = colIdx(headers, '交互次数');
  const iScore = colIdx(headers, '综合评分');
  const iActive = colIdx(headers, '活跃占比');
  const iQuiz = colIdx(headers, '自评等级');
  const iOrp = colIdx(headers, '最终ORP');
  const iRatio = colIdx(headers, '最终稀释比');
  if (iName < 0 || iScore < 0) throw new Error('CSV 缺少「姓名」或「综合评分」列, 不是学情导出的格式');

  const students = rows.map(r => ({
    name: (r[iName] || '').trim() || '未命名',
    online: iStatus >= 0 && r[iStatus] === '在线',
    hints: iHints >= 0 ? num(r[iHints]) || 0 : 0,
    answers: iAnswers >= 0 ? num(r[iAnswers]) || 0 : 0,
    errors: iErrors >= 0 ? num(r[iErrors]) || 0 : 0,
    interactions: iInteract >= 0 ? num(r[iInteract]) || 0 : 0,
    active: iActive >= 0 ? num(r[iActive]) : null,
    quiz: iQuiz >= 0 ? (r[iQuiz] || '').trim() : '',
    orp: iOrp >= 0 ? num(r[iOrp]) : null,
    ratio: iRatio >= 0 ? (r[iRatio] || '').trim() : '',
    score: num(r[iScore]),
  })).filter(s => s.name && !isNaN(s.score));

  const total = students.length;
  const scores = students.map(s => s.score);
  const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
  const mastered = students.filter(s => s.quiz && s.quiz.includes('掌握') && !s.quiz.includes('基本')).length;
  const review = students.filter(s => s.quiz && s.quiz.includes('复习')).length;
  const dist = [0, 0, 0, 0, 0]; // <60, 60-69, 70-79, 80-89, 90+
  for (const sc of scores) {
    if (sc < 60) dist[0]++;
    else if (sc < 70) dist[1]++;
    else if (sc < 80) dist[2]++;
    else if (sc < 90) dist[3]++;
    else dist[4]++;
  }
  const orpVals = students.map(s => s.orp).filter(v => v != null && !isNaN(v));
  const quizCount = {};
  for (const s of students) if (s.quiz) quizCount[s.quiz] = (quizCount[s.quiz] || 0) + 1;

  return {
    students, total, avg,
    online: students.filter(s => s.online).length,
    passRate: total ? Math.round(scores.filter(sc => sc >= 60).length / total * 100) : 0,
    mastered, review,
    hintTotal: students.reduce((a, s) => a + s.hints, 0),
    answerTotal: students.reduce((a, s) => a + s.answers, 0),
    interactTotal: students.reduce((a, s) => a + s.interactions, 0),
    dist,
    distLabels: ['<60', '60-69', '70-79', '80-89', '90+'],
    orpVals,
    orpMax: orpVals.length ? Math.max(...orpVals) : 0,
    quizCount,
  };
}

// ---------- 3. 大屏 HTML ----------
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildHtml(stats, opts) {
  const hasOrp = stats.orpVals.length > 0;
  const top10 = stats.students.slice().sort((a, b) => b.score - a.score).slice(0, 10);
  const quizItems = Object.entries(stats.quizCount);
  const now = new Date();
  const timeStr = now.toLocaleString('zh-CN', { hour12: false });

  const orpRows = hasOrp
    ? stats.students.filter(s => s.orp != null && !isNaN(s.orp))
        .slice().sort((a, b) => a.orp - b.orp)
        .map(s => `<div class="orp-row"><span class="orp-name">${esc(s.name)}</span><span class="orp-bar-wrap"><span class="orp-bar" style="width:${Math.round(s.orp / stats.orpMax * 100)}%"></span></span><span class="orp-val">${Math.round(s.orp)}${s.ratio ? ' · ' + esc(s.ratio) : ''}</span></div>`).join('')
    : '';

  const quizPieData = quizItems.length
    ? quizItems.map(([k, v]) => ({ name: k, value: v }))
    : [{ name: '未自评', value: stats.total }];

  const tableRows = stats.students.map((s, i) => `
    <tr class="${s.score < 60 ? 'row-warn' : ''}">
      <td>${i + 1}</td><td class="td-name">${esc(s.name)}</td>
      <td>${s.online ? '<span class="dot on"></span>在线' : '<span class="dot off"></span>离线'}</td>
      <td>${s.hints}</td><td>${s.answers}</td><td>${s.errors}</td>
      <td>${s.interactions}</td><td>${s.active != null ? s.active + '%' : '-'}</td>
      <td>${s.quiz ? esc(s.quiz) : '<span class="dim">-</span>'}</td>
      <td><span class="score-chip ${s.score >= 85 ? 'c-high' : s.score >= 60 ? 'c-mid' : 'c-low'}">${Math.round(s.score)}</span></td>
    </tr>`).join('');

  const ranking = top10.map((s, i) => `
    <div class="rank-item ${i < 3 ? 'top' : ''}"><span class="rank-num">${i + 1}</span><span class="rank-name">${esc(s.name)}</span><span class="rank-bar" style="width:${Math.max(4, Math.round(s.score / 100 * 100))}%"></span><span class="rank-val">${Math.round(s.score)}</span></div>`).join('');

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(opts.title || '课堂学情复盘')}</title>
<style>
:root{--bg:#0a1628;--panel:#10233d;--line:#1e3a5f;--txt:#dbeafe;--dim:#64809e;
--teal:#2dd4bf;--blue:#38bdf8;--amber:#fbbf24;--rose:#fb7185;--violet:#a78bfa}
*{margin:0;padding:0;box-sizing:border-box}
body{background:radial-gradient(1200px 600px at 50% -10%,#123456 0%,var(--bg) 60%);color:var(--txt);
font-family:"Microsoft YaHei",system-ui,sans-serif;min-height:100vh;padding:24px 28px 40px}
.head{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:18px;flex-wrap:wrap;gap:8px}
.head h1{font-size:26px;letter-spacing:2px;background:linear-gradient(90deg,var(--teal),var(--blue));
-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}
.head .meta{font-size:13px;color:var(--dim)}
.cards{display:grid;grid-template-columns:repeat(6,1fr);gap:12px;margin-bottom:16px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:14px 16px;position:relative;overflow:hidden}
.card::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--teal)}
.card .v{font-size:30px;font-weight:800;color:var(--teal)}
.card:nth-child(2) .v{color:var(--blue)}.card:nth-child(3) .v{color:var(--amber)}
.card:nth-child(4) .v{color:var(--violet)}.card:nth-child(5) .v{color:var(--rose)}.card:nth-child(6) .v{color:var(--teal)}
.card .k{font-size:12px;color:var(--dim);margin-top:4px}
.grid{display:grid;grid-template-columns:1.2fr 1fr 1fr;gap:14px;margin-bottom:14px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:14px}
.panel h3{font-size:13px;color:var(--dim);letter-spacing:1px;margin-bottom:10px}
.chart{width:100%;height:230px}
.orp-list{display:flex;flex-direction:column;gap:7px;overflow:auto;max-height:250px}
.orp-row{display:grid;grid-template-columns:64px 1fr 96px;gap:8px;align-items:center;font-size:12px}
.orp-name{color:var(--txt);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orp-bar-wrap{height:10px;background:#0d1f36;border-radius:5px;overflow:hidden}
.orp-bar{display:block;height:100%;background:linear-gradient(90deg,var(--teal),var(--blue));border-radius:5px}
.orp-val{color:var(--blue);text-align:right;font-variant-numeric:tabular-nums}
.rank-item{display:grid;grid-template-columns:24px 72px 1fr 34px;gap:8px;align-items:center;margin:7px 0;font-size:12px}
.rank-num{width:20px;height:20px;line-height:20px;text-align:center;border-radius:5px;background:#0d1f36;color:var(--dim)}
.rank-item.top .rank-num{background:var(--amber);color:#0a1628;font-weight:700}
.rank-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rank-bar{height:8px;background:#0d1f36;border-radius:4px;overflow:hidden;position:relative}
.rank-bar::after{content:"";position:absolute;inset:0;width:100%;background:linear-gradient(90deg,var(--blue),var(--teal));border-radius:4px}
.rank-val{color:var(--blue);text-align:right}
.tbl-panel{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:14px;margin-bottom:14px}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th{color:var(--dim);font-weight:600;text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);font-size:12px}
td{padding:8px 10px;border-bottom:1px solid #142944;font-variant-numeric:tabular-nums}
tr.row-warn td{background:rgba(251,113,133,.07)}
.td-name{font-weight:600}
.dim{color:var(--dim)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;vertical-align:1px}
.dot.on{background:var(--teal)}.dot.off{background:var(--dim)}
.score-chip{display:inline-block;min-width:34px;text-align:center;padding:2px 8px;border-radius:5px;font-weight:700}
.c-high{background:rgba(45,212,191,.15);color:var(--teal)}
.c-mid{background:rgba(251,191,36,.15);color:var(--amber)}
.c-low{background:rgba(251,113,133,.15);color:var(--rose)}
.foot{color:var(--dim);font-size:12px;text-align:center;margin-top:10px}
.fallback{padding:60px;text-align:center;color:var(--dim)}
@media (max-width:1100px){.cards{grid-template-columns:repeat(3,1fr)}.grid{grid-template-columns:1fr}}
</style>
</head><body>
<div class="head">
  <h1>${esc(opts.title || '课堂学情复盘大屏')}</h1>
  <div class="meta">生成时间 ${timeStr} · 共 ${stats.total} 名学生 · 仅本地数据</div>
</div>
<div class="cards">
  <div class="card"><div class="v">${stats.total}</div><div class="k">学生总数</div></div>
  <div class="card"><div class="v">${stats.avg}</div><div class="k">综合均分</div></div>
  <div class="card"><div class="v">${stats.passRate}%</div><div class="k">达标率 (≥60)</div></div>
  <div class="card"><div class="v">${stats.mastered}</div><div class="k">自评已掌握</div></div>
  <div class="card"><div class="v">${stats.review}</div><div class="k">自评需复习</div></div>
  <div class="card"><div class="v">${stats.interactTotal}</div><div class="k">全班总交互</div></div>
</div>
<div class="grid">
  <div class="panel"><h3>综合评分分布</h3><div id="distChart" class="chart"></div></div>
  <div class="panel"><h3>掌握度自评分布</h3><div id="quizChart" class="chart"></div></div>
  <div class="panel"><h3>综合评分 Top 10</h3>${ranking}</div>
</div>
${hasOrp ? `<div class="grid" style="grid-template-columns:2fr 1fr"><div class="panel"><h3>最终 ORP 读数分布（按读数升序）</h3><div class="orp-list">${orpRows}</div></div><div class="panel"><h3>求助行为</h3><div id="helpChart" class="chart"></div></div></div>` : ''}
<div class="tbl-panel">
  <h3 style="font-size:13px;color:var(--dim);letter-spacing:1px;margin-bottom:10px">学生明细</h3>
  <table>
  <thead><tr><th>#</th><th>姓名</th><th>状态</th><th>提示</th><th>答案</th><th>失败</th><th>交互</th><th>活跃</th><th>自评</th><th>综合评分</th></tr></thead>
  <tbody>${tableRows}</tbody>
  </table>
</div>
<div class="foot">本大屏由课堂学情工具包生成 · 数据仅存本地 · 仅作教学参考</div>
<script id="echarts-bundle"></script>
<script>
(function(){
  if (typeof echarts === 'undefined') {
    document.querySelectorAll('.chart').forEach(function(el){
      el.innerHTML = '<div class="fallback">图表需 echarts.min.js（与本文件生成脚本同目录），表格数据仍完整可用</div>';
    });
    return;
  }
  var dist = echarts.init(document.getElementById('distChart'));
  dist.setOption({backgroundColor:'transparent',grid:{left:34,right:10,top:20,bottom:22},
    xAxis:{type:'category',data:${JSON.stringify(stats.distLabels)},axisLine:{lineStyle:{color:'#1e3a5f'}},axisLabel:{color:'#64809e',fontSize:11}},
    yAxis:{type:'value',splitLine:{lineStyle:{color:'#142944'}},axisLabel:{color:'#64809e',fontSize:11}},
    tooltip:{trigger:'axis'},
    series:[{type:'bar',data:${JSON.stringify(stats.dist)},barWidth:36,itemStyle:{borderRadius:[4,4,0,0],
      color:new echarts.graphic.LinearGradient(0,0,0,1,[{offset:0,color:'#38bdf8'},{offset:1,color:'#0e7490'}])},
      label:{show:true,position:'top',color:'#dbeafe',fontSize:12}}]});
  var quiz = echarts.init(document.getElementById('quizChart'));
  quiz.setOption({backgroundColor:'transparent',
    tooltip:{trigger:'item'},
    legend:{bottom:0,textStyle:{color:'#64809e',fontSize:11}},
    series:[{type:'pie',radius:['42%','68%'],center:['50%','44%'],
      label:{color:'#dbeafe',fontSize:11},
      data:${JSON.stringify(quizPieData)},
      color:['#2dd4bf','#fbbf24','#fb7185','#a78bfa','#38bdf8']}]});
  ${hasOrp ? `
  var help = echarts.init(document.getElementById('helpChart'));
  help.setOption({backgroundColor:'transparent',grid:{left:70,right:20,top:24,bottom:24},
    xAxis:{type:'value',splitLine:{lineStyle:{color:'#142944'}},axisLabel:{color:'#64809e',fontSize:11}},
    yAxis:{type:'category',data:['查看答案','请求提示'],axisLabel:{color:'#dbeafe',fontSize:12}},
    tooltip:{},
    series:[{type:'bar',data:[${stats.answerTotal},${stats.hintTotal}],barWidth:16,
      label:{show:true,position:'right',color:'#dbeafe',fontSize:12},
      itemStyle:{borderRadius:[0,4,4,0],
      color:function(p){return p.dataIndex===0?'#fb7185':'#fbbf24';}}}]});` : ''}
  window.addEventListener('resize',function(){dist.resize();quiz.resize();${hasOrp ? 'help.resize();' : ''}});
})();
<\/script>

// 占位符：echarts-bundle 在写文件前由 Node 侧替换
__ECHARTS_BUNDLE__

</body></html>
`
;
}

// ---------- 4. 主流程 ----------
function main() {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.log('用法: node csv2dash.js <学情CSV路径> [输出HTML路径]');
    process.exit(1);
  }
  const csvPath = path.resolve(args[0]);
  const outPath = args[1] ? path.resolve(args[1]) : path.join(path.dirname(csvPath), '学情复盘大屏.html');
  const { headers, rows } = parseCsv(fs.readFileSync(csvPath, 'utf8'));
  const stats = buildStats({ headers, rows });
  let html = buildHtml(stats, { title: '课堂学情复盘' });

  // 内嵌 ECharts：若脚本同目录有 echarts.min.js 则内联，否则留空(降级)
  const echPath = path.join(__dirname, 'echarts.min.js');
  if (fs.existsSync(echPath)) {
    const ech = fs.readFileSync(echPath, 'utf8');
    html = html.replace('__ECHARTS_BUNDLE__', '<script>\n' + ech + '\n</script>');
    console.log('  [内嵌 ECharts] ' + (ech.length / 1024).toFixed(0) + ' KB');
  } else {
    html = html.replace('__ECHARTS_BUNDLE__', '<!-- 未找到 echarts.min.js, 图表降级为纯表格 -->');
    console.log('  [警告] 未找到 echarts.min.js, 图表不可用(表格仍完整)');
  }

  // 去掉占位符残留
  html = html.replace('__ECHARTS_BUNDLE__', '');

  fs.writeFileSync(outPath, html, 'utf8');
  console.log('  [完成] 已生成: ' + outPath);
  console.log('  [统计] 学生 ' + stats.total + ' 人 · 均分 ' + stats.avg + ' · 达标率 ' + stats.passRate + '%');
}

if (require.main === module) main();
module.exports = { parseCsv, buildStats, buildHtml, main };
