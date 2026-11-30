/**
 * 一杆清台的宿主页：把 HTML5 台球挂进小程序的全屏层。
 *
 * 【为什么不直接用 iframe 加载原版 index.html】
 *   小程序外壳的 CSP 是 `default-src 'none'`，iframe 会被直接拦掉。
 *   所以只能把 DOM / CSS / JS 全部搬进来，由这一层负责挂载。
 *
 * 【为什么单独一个 screen 而不是塞进 game-screen】
 *   一杆清台自带完整的 DOM 界面（开始页 / 设置 / 回放 / 开发者终端）
 *   和自己的 requestAnimationFrame 渲染循环，不是 tick+draw 那套契约。
 *   硬塞进 game-screen 要把界面层整个重写，手感也会变。
 *
 * 【相对上游改了什么】
 *   1. 砍掉全部大模型 API（11 家供应商、Key 配置、沙箱推演、思考深度）
 *   2. 砍掉全部联机（PeerJS 配对码 + Android 局域网桥）
 *   3. AI 对手一律本地计算，见 game.js 里的 aiTakeShot
 *   详见 docs/yigan-fork.md，改动点都标了【小程序版】。
 */
import { h } from '../../core/util.js';
import { recordBest } from '../../core/scores.js';
import { submitTotalScore } from '../../sdk/leaderboard.js';
import { accountForBoard, getAccount } from '../../sdk/account.js';
import { computeRunScore } from './scoring.js';
import './yigan.css';
import { playBgm, stopBgm } from '../../core/audio.js';
// 【为什么要在 screen.js 里 import game.js】game.js 是 IIFE，导入即执行：
//   它会把物理、规则、AI、渲染全部装好，并注册 window.appBack / appPause / appResume。
//   放在这里而不是 HTML 的 <script> 里，是因为小程序用打包器，没有原生的脚本加载。
//   【注意】它不再自动 boot()，启动时机由下面的 __yiganBoot() 控制。
import './game.js';

/** 游戏 DOM 模板（原 index.html 的 body 部分，已去掉 script 标签） */
const TEMPLATE = "<div class=\"app\" id=\"ygApp\">\r\n  <main class=\"stage\" id=\"stage\">\r\n    <canvas id=\"felt\" aria-label=\"台球桌\"></canvas>\r\n\r\n    <div class=\"stage-top\">\r\n      <div class=\"brand\">\r\n        <div class=\"logo-ball\"><span>8</span></div>\r\n        <div class=\"brand-text\">\r\n          <h1>一杆清台</h1>\r\n          <span id=\"modeTag\">经典八球</span>\r\n        </div>\r\n      </div>\r\n      <div class=\"top-actions\">\r\n        <!-- 【为什么退出放在这里】用户要求「一杆清台小游戏版支持退出 — 退出按钮放在声音按钮左边」。\r\n     放在右上角工具条里，和音效/辅助线/菜单同一排，符合「设置永远在右上角」的一贯位置。 -->\r\n<button class=\"icon-btn\" id=\"btnExit\" aria-label=\"退出\" title=\"退出\">\r\n          <svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3\"/><path d=\"M10 8l-4 4 4 4\"/><path d=\"M6 12h9\"/></svg>\r\n        </button>\r\n        <button class=\"icon-btn\" id=\"btnSound\" aria-label=\"音效\" aria-pressed=\"true\">\r\n          <svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M4 9.5v5h3.6L13 19V5L7.6 9.5H4z\"/><path class=\"wave\" d=\"M16 8.6a5 5 0 010 6.8\"/><path class=\"wave\" d=\"M18.4 6a8.6 8.6 0 010 12\"/><path class=\"mute\" d=\"M4 4l16 16\"/></svg>\r\n        </button>\r\n        <button class=\"icon-btn on\" id=\"btnAim\" aria-label=\"辅助线\" aria-pressed=\"true\">\r\n          <svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><circle cx=\"12\" cy=\"12\" r=\"5.2\"/><path d=\"M12 2v4M12 18v4M2 12h4M18 12h4\"/><circle cx=\"12\" cy=\"12\" r=\"1.1\" class=\"fill\"/></svg>\r\n        </button>\r\n        <button class=\"icon-btn\" id=\"btnMenu\" aria-label=\"菜单\">\r\n          <svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M4 7h16M4 12h16M4 17h16\"/></svg>\r\n        </button>\r\n      </div>\r\n    </div>\r\n\r\n    <div class=\"banner\" id=\"banner\"><b></b><span></span></div>\r\n    <div class=\"ai-badge\" id=\"aiBadge\"><i></i><span>AI 正在思考</span></div>\r\n    <div class=\"hint-bar\" id=\"hintBar\">拖动桌面瞄准 · 右侧球杆下滑击球</div>\r\n    <div class=\"hand-hint\" id=\"handHint\">拖动白球，放到合适的位置</div>\r\n    <!-- 玩家沙箱（1.5.2）：absolute 而非 fixed，因为 .app 整体旋转，fixed 不跟着转 -->\r\n    <button class=\"sandbox-fab\" id=\"sandboxBtn\" hidden>进入沙箱</button>\r\n\r\n    <div class=\"cue-dock\" id=\"cueDock\" aria-label=\"球杆控制\">\r\n      <div class=\"dock-top\">\r\n        <span>微调</span>\r\n        <button id=\"fineReset\" aria-label=\"角度归零\" title=\"角度归零\">↺</button>\r\n      </div>\r\n      <div class=\"fine-knob\" id=\"fineKnob\" role=\"slider\" tabindex=\"0\"\r\n           aria-label=\"上下滑动微调角度\" aria-valuemin=\"-20\" aria-valuemax=\"20\" aria-valuenow=\"0\">\r\n        <i></i>\r\n      </div>\r\n      <div class=\"cue-track\" id=\"cueTrack\" role=\"slider\" tabindex=\"0\"\r\n           aria-label=\"向下滑动球杆，滑动越长力度越大\" aria-valuemin=\"10\" aria-valuemax=\"100\" aria-valuenow=\"10\">\r\n        <div class=\"cue-fill\" id=\"cueFill\"></div>\r\n        <div class=\"cue-stick\" id=\"cueStick\">\r\n          <span class=\"cue-tip\"></span>\r\n          <span class=\"cue-shaft\"></span>\r\n          <span class=\"cue-wrap\"></span>\r\n          <span class=\"cue-butt\"></span>\r\n        </div>\r\n      </div>\r\n      <div class=\"dock-power\"><span>力度</span></div>\r\n      <div class=\"dock-hint\" id=\"dockHint\">下滑击球</div>\r\n    </div>\r\n  </main>\r\n\r\n  <aside class=\"panel\">\r\n    <div class=\"panel-head\">\r\n      <span class=\"panel-kicker\">MATCH</span>\r\n      <span class=\"rule-tag\" id=\"ruleTag\">8-BALL</span>\r\n    </div>\r\n\r\n    <div class=\"scoreboard\" id=\"scoreboard\"></div>\r\n\r\n    <div class=\"match-box\">\r\n      <div class=\"match-line\" id=\"matchStatus\">准备开球</div>\r\n      <div class=\"target-line\" id=\"targetLine\">目标：任意球</div>\r\n    </div>\r\n\r\n    <div class=\"swing-card\">\r\n      <div class=\"swing-arrow\">↓</div>\r\n      <div class=\"swing-text\">\r\n        <b>下滑球杆击球</b>\r\n        <span>滑动越长 · 力度越大</span>\r\n      </div>\r\n    </div>\r\n    <div class=\"fine-tip\"><span>↕</span> 竖杆顶部旋钮：上下滑动微调方向</div>\r\n\r\n    <div class=\"log\" id=\"log\"></div>\r\n\r\n    <div class=\"panel-foot\">\r\n      <button id=\"btnNew\"><span>↻</span> 新一局</button>\r\n      <button id=\"btnSettings\"><span>⚙</span> 设置</button>\r\n    </div>\r\n  </aside>\r\n</div>\r\n\r\n<!-- 欢迎页 -->\r\n<div class=\"overlay show\" id=\"welcome\">\r\n  <div class=\"welcome-card\">\r\n    <div class=\"welcome-glow\"></div>\r\n    <div class=\"eyebrow\">PHYSICS POOL · DSH</div>\r\n    <h1>一杆清台</h1>\r\n    <p class=\"sub\">真实碰撞物理 · 完整规则 · 本地 AI 对手</p>\r\n\r\n    <div class=\"welcome-block\">\r\n      <label>玩法</label>\r\n      <div class=\"segment mode-seg\">\r\n        <button data-mode=\"8ball\" class=\"active\"><b>经典八球</b><small>全色 / 花色 / 黑八</small></button>\r\n        <button data-mode=\"9ball\"><b>九球</b><small>1 → 9 顺序</small></button>\r\n        <button data-mode=\"10ball\"><b>十球</b><small>1 → 10 顺序</small></button>\r\n        <button data-mode=\"rotation\"><b>轮转</b><small>最低球先碰</small></button>\r\n        <button data-mode=\"snooker\"><b>斯诺克</b><small>红球 / 彩球 / 计分</small></button>\r\n        <button data-mode=\"snooker6\"><b>6 红球</b><small>短局斯诺克</small></button>\r\n      </div>\r\n    </div>\r\n\r\n    <div class=\"welcome-block\">\r\n      <label>对局</label>\r\n      <div class=\"seat-setup\">\r\n        <div class=\"seat-row\">\r\n          <span class=\"seat-tag\">P1</span>\r\n          <select id=\"seat0Type\" aria-label=\"玩家1类型\"></select>\r\n          <select id=\"seat0Difficulty\" class=\"seat-diff\" aria-label=\"玩家1难度\">\r\n            <option value=\"easy\">休闲</option><option value=\"normal\">标准</option><option value=\"master\">专家</option>\r\n          </select>\r\n        </div>\r\n        <div class=\"seat-row\">\r\n          <span class=\"seat-tag\">P2</span>\r\n          <select id=\"seat1Type\" aria-label=\"玩家2类型\"></select>\r\n          <select id=\"seat1Difficulty\" class=\"seat-diff\" aria-label=\"玩家2难度\">\r\n            <option value=\"easy\">休闲</option><option value=\"normal\">标准</option><option value=\"master\">专家</option>\r\n          </select>\r\n        </div>\r\n      </div>\r\n        <div class=\"api-note\" id=\"welcomeApiNote\">对手由本地引擎计算，不联网。</div>\n    </div>\r\n\r\n    <div class=\"welcome-actions\">\r\n      <button class=\"primary\" id=\"startGame\">开始对局</button>\r\n      <button class=\"ghost\" id=\"welcomeReplay\">回放</button>\r\n      <button class=\"ghost\" id=\"welcomeSettings\">设置</button>\r\n    </div>\r\n    <div class=\"fineprint\">全部计算在本机完成，不联网、不上传任何数据。</div>\r\n  </div>\r\n</div>\r\n\r\n<!-- 菜单 -->\r\n<div class=\"overlay\" id=\"menuModal\">\r\n  <div class=\"modal small\">\r\n    <div class=\"modal-head\"><h2>暂停</h2><button class=\"x\" data-close=\"menuModal\">✕</button></div>\r\n    <div class=\"menu-list\">\r\n      <button id=\"resumeBtn\"><span>▶</span><b>继续对局</b><small>回到球桌</small></button>\r\n      <button id=\"menuNew\"><span>↻</span><b>重新开局</b><small>当前比分将清空</small></button>\r\n      <button id=\"menuSettings\"><span>⚙</span><b>设置</b><small>模式与对手</small></button>\r\n      <button id=\"menuRules\"><span>?</span><b>玩法说明</b><small>八球与斯诺克规则</small></button>\r\n      <button id=\"menuReplay\" hidden><span>▶</span><b>回放</b><small>最近的对局</small></button>\r\n      <button id=\"menuTerm\" hidden><span>$</span><b>开发者终端</b><small>$shell · #root</small></button>\r\n      <button id=\"menuExit\"><span>⏻</span><b>退出游戏</b><small>关闭 App</small></button>\r\n    </div>\r\n  </div>\r\n</div>\r\n\r\n<!-- 设置 -->\r\n<div class=\"overlay\" id=\"settingsModal\">\r\n  <div class=\"modal settings\">\r\n    <div class=\"modal-head settings-head\">\r\n      <div class=\"settings-title\"><div class=\"eyebrow\">SETTINGS</div><h2>设置</h2></div>\r\n      <div class=\"settings-tabs\" id=\"settingsTabs\">\r\n        <button data-tab=\"match\" class=\"active\">对局</button>\n        <button data-tab=\"model\">模型</button>\r\n      </div>\r\n      <button class=\"x\" data-close=\"settingsModal\">✕</button>\r\n    </div>\r\n    <div class=\"settings-scroll\">\r\n      <section data-pane=\"match\">\r\n        <h3>对局</h3>\r\n        <div class=\"field-row\">\r\n          <label class=\"field\"><span>玩法模式</span>\r\n            <select id=\"setMode\"><option value=\"8ball\">经典八球</option><option value=\"9ball\">九球</option><option value=\"10ball\">十球</option><option value=\"rotation\">轮转追分</option><option value=\"snooker\">斯诺克（简化）</option><option value=\"snooker6\">6 红球斯诺克</option></select>\r\n          </label>\r\n          <label class=\"field\"><span>对手</span>\r\n          <select id=\"setOpponent\"><option value=\"local\">本地 AI</option><option value=\"human\">同机双人</option></select>\n          </label>\r\n        </div>\r\n        <div class=\"field-row\">\r\n          <label class=\"field\"><span>AI 难度</span>\r\n            <select id=\"setDifficulty\"><option value=\"easy\">休闲</option><option value=\"normal\">标准</option><option value=\"master\">大师</option></select>\r\n          </label>\r\n          <div class=\"field switches\">\r\n            <span>辅助</span>\r\n            <label class=\"switch\"><input type=\"checkbox\" id=\"setAim\"><i></i><em>瞄准线</em></label>\r\n            <label class=\"switch\"><input type=\"checkbox\" id=\"setSound\"><i></i><em>音效</em></label>\r\n          </div>\r\n        </div>\r\n      </section>\r\n\r\n      <!-- 【为什么这个面板什么控件都没有】小程序版没有网络权限，\n           接不了任何大模型；但上游原版设置页有整整一屏模型配置，\n           直接删干净会让老玩家以为功能坏了。留一个说明面板，\n           告诉他们功能没消失，只是这个版本用不了、去哪能用。 -->\n      <section data-pane=\"model\" class=\"pane-hidden\">\n        <h3>模型设置</h3>\n        <p class=\"model-note\">因网络限制，模型和排行榜无法共存<br>体验完整版请移步</p>\n      </section>\n\n      <section class=\"about\">\r\n        <h3>关于</h3>\r\n        <div class=\"about-row\">\r\n          <span>一杆清台</span>\r\n          <button type=\"button\" id=\"versionTap\" title=\"连续点击 7 次开启开发者模式\">v1.4.15</button>\r\n          <span id=\"devState\">开发者模式未开启</span>\r\n        </div>\r\n        <button type=\"button\" id=\"devOpenTerm\" class=\"ghost dev-open\" hidden>打开 $shell</button>\r\n      </section>\r\n      <p class=\"fineprint\">修改模式或对手后，保存会开始新的一局。AI 对手由本地引擎枚举合法球路后选择，不联网。</p>\n    </div>\r\n    <div class=\"modal-actions\">\r\n      <button class=\"ghost\" id=\"settingsHome\">返回主页</button>\r\n      <button class=\"ghost\" data-close=\"settingsModal\">取消</button>\r\n      <button class=\"primary\" id=\"saveSettings\">保存并开局</button>\r\n    </div>\r\n  </div>\r\n</div>\r\n\r\n<!-- 规则 -->\r\n<div class=\"overlay\" id=\"rulesModal\">\r\n  <div class=\"modal rules\">\r\n    <div class=\"modal-head\"><h2>玩法说明</h2><button class=\"x\" data-close=\"rulesModal\">✕</button></div>\r\n    <div class=\"rules-scroll\">\r\n      <h3>经典八球</h3>\r\n      <p>开球后球桌为开放状态，第一颗合法入袋的球决定你的组别：全色（1–7）或花色（9–15）。清完本组后打进黑八获胜。提前打进黑八、打黑八时白球落袋、或先碰到对方的球，都会判负或犯规。</p>\r\n      <h3>九球</h3>\r\n      <p>按 1 到 9 的顺序，每一杆必须先碰台面上号码最小的球。任何球入袋都可以继续击球；9 号球在任何合法击球中入袋即获胜。犯规后对手获得自由球。</p>\r\n      <h3>轮转追分</h3>\r\n      <p>15 颗球，每杆必须先碰号码最小的球，但可以打进任意球并得到该球号码的分数。先到 61 分获胜；如果球全部打完还没到 61 分，分高者胜。</p>\r\n      <h3>斯诺克</h3>\r\n      <p>红球 1 分，黄 2、绿 3、咖啡 4、蓝 5、粉 6、黑 7。红球与彩球交替击打；还有红球时彩球入袋会重摆。红球清完后按分值从低到高打彩球。犯规会送给对手至少 4 分。</p>\r\n      <h3>操作</h3>\r\n      <p>在桌面上拖动瞄准。右侧竖杆：向下滑动蓄力，松手击球，滑动越长力度越大。杆上方的旋钮上下滑动可微调角度，↺ 归零。力度完全由下滑距离决定，不显示数字；AI 回合、球滚动或自由球未摆放时球杆区会禁用。犯规后获得自由球，拖动白球到合法位置即可。开启辅助线会显示假想球、目标球去向、白球撞击后约 3cm 的青色偏转参考线，以及库边反射。斯诺克中当前可打的球会有金色标记。</p>\r\n      <h3>对手</h3>\r\n      <p>本地 AI 会枚举所有「目标球 × 袋口」组合，检查遮挡、切球角度和走位风险，再按难度加入误差。</p>\r\n    </div>\r\n    <div class=\"modal-actions\"><button class=\"primary\" data-close=\"rulesModal\">知道了</button></div>\r\n  </div>\r\n</div>\r\n\r\n<!-- 结算 -->\r\n<div class=\"overlay\" id=\"overModal\">\r\n  <div class=\"modal over\">\r\n    <div class=\"over-emblem\" id=\"overEmblem\">🏆</div>\r\n    <div class=\"eyebrow\" id=\"overEyebrow\">FRAME OVER</div>\r\n    <h2 id=\"overTitle\">你赢了</h2>\r\n    <p id=\"overSub\">清台成功</p>\r\n    <div class=\"over-score\" id=\"overScore\"></div>\r\n    <div class=\"modal-actions\">\r\n      <button class=\"ghost\" id=\"overReplay\">回放</button>\r\n      <button class=\"ghost\" id=\"overMenu\">返回菜单</button>\r\n      <button class=\"primary\" id=\"overAgain\">再来一局</button>\r\n    </div>\r\n  </div>\r\n</div>\r\n\r\n<!-- 导出选项 -->\r\n<div class=\"overlay\" id=\"exportModal\">\r\n  <div class=\"modal export-modal\">\r\n    <div class=\"modal-head\">\r\n      <div><div class=\"eyebrow\">EXPORT</div><h2>导出回放</h2></div>\r\n      <button class=\"x\" data-close=\"exportModal\">✕</button>\r\n    </div>\r\n    <div class=\"export-scroll\">\r\n      <p class=\"lan-lead\">对局过程必选，其余按需导出。</p>\r\n      <label class=\"export-check\"><input type=\"checkbox\" checked disabled><span><b>对局过程</b><small>球局、击球、比分、胜负</small></span></label>\r\n      <label class=\"export-check\"><input type=\"checkbox\" id=\"exportSandbox\" checked><span><b>模型沙箱</b><small>沙箱推演和桌台片段</small></span></label>\r\n      <label class=\"export-check\"><input type=\"checkbox\" id=\"exportThinking\" checked><span><b>模型思考</b><small>模型返回的 reasoning / thinking 片段</small></span></label>\r\n      <label class=\"export-check\"><input type=\"checkbox\" id=\"exportFrames\" checked><span><b>逐帧球位</b><small>关闭后文件更小，但回放不能逐帧移动</small></span></label>\r\n    </div>\r\n    <div class=\"modal-actions\">\r\n      <button class=\"ghost\" data-close=\"exportModal\">取消</button>\r\n      <button class=\"primary\" id=\"exportGo\">导出 JSON</button>\r\n    </div>\r\n  </div>\r\n</div>\r\n\r\n<!-- 开发者终端 -->\r\n<div class=\"overlay\" id=\"terminalModal\">\r\n  <div class=\"modal terminal\">\r\n    <div class=\"term-head\">\r\n      <div class=\"term-titlebar\">\r\n        <span class=\"term-app\">LOCAL</span>\r\n        <h2><span id=\"termTitle\">$shell</span></h2>\r\n        <span class=\"term-session\">pts/0</span>\r\n      </div>\r\n      <button class=\"x\" data-close=\"terminalModal\">✕</button>\r\n    </div>\r\n    <div class=\"term-log\" id=\"termLog\"></div>\r\n    <div class=\"term-toolbar\" id=\"termToolbar\">\r\n      <button data-term-key=\"tab\">TAB</button>\r\n      <button data-term-key=\"up\">↑</button>\r\n      <button data-term-key=\"down\">↓</button>\r\n      <button data-term-key=\"left\">←</button>\r\n      <button data-term-key=\"right\">→</button>\r\n      <button data-term-key=\"clear\">CLR</button>\r\n      <span class=\"term-meta\">UTF-8</span>\r\n    </div>\r\n    <div class=\"term-row\">\r\n      <span class=\"term-prompt\" id=\"termPrompt\">$</span>\r\n      <input id=\"termInput\" autocomplete=\"off\" spellcheck=\"false\" autocapitalize=\"off\" placeholder=\"输入 help\">\r\n      <button id=\"termRun\">↵</button>\r\n    </div>\r\n    <div class=\"term-hint\" id=\"termHint\">开发者模式 · 输入 #root 获取更高权限</div>\r\n  </div>\r\n</div>\r\n\r\n<!-- 回放 -->\r\n<div class=\"replay-overlay\" id=\"replayModal\">\r\n  <div class=\"replay-top\">\r\n    <div class=\"replay-brand\">\r\n      <span class=\"replay-kicker\">REPLAY</span>\r\n      <b id=\"replayTitle\">对局回放</b>\r\n      <select id=\"replaySelect\"></select>\r\n    </div>\r\n    <div class=\"replay-modes\">\r\n      <button data-rmode=\"match\" class=\"active\">对局</button>\r\n      <button data-rmode=\"thinking\">对局+沙箱</button>\r\n    </div>\r\n    <button id=\"replayGuide\" class=\"active\" title=\"显示击球辅助线\">辅助线</button>\r\n    <button id=\"replayExport\">导出 JSON</button>\r\n    <button class=\"x replay-x\" id=\"replayClose\">✕</button>\r\n  </div>\r\n  <div class=\"replay-caption\" id=\"replayCaption\"></div>\r\n  <div class=\"replay-transparent\"></div>\r\n  <div class=\"replay-think-prompt\" id=\"replayThinkPrompt\" hidden>\r\n    <b>检测到模型思考片段</b>\r\n    <p id=\"replayThinkPromptText\">是否在空白处显示？</p>\r\n    <div>\r\n      <button id=\"replayThinkShow\">显示思考</button>\r\n      <button id=\"replayThinkTranslate\" hidden>先翻译思考片段</button>\r\n      <button id=\"replayThinkHide\">不显示</button>\r\n    </div>\r\n  </div>\r\n  <div class=\"replay-think-panel\" id=\"replayThinkPanel\" hidden>\r\n    <div class=\"rtp-head\"><b id=\"replayThinkTitle\">模型思考</b><span id=\"replayThinkMeta\"></span><button id=\"replayThinkClose\">✕</button></div>\r\n    <div class=\"rtp-body\" id=\"replayThinkBody\"></div>\r\n  </div>\r\n  <div class=\"replay-panel\">\r\n    <div class=\"replay-controls\">\r\n      <button id=\"replayPrev\">◀</button>\r\n      <button id=\"replayPlay\">▶</button>\r\n      <button id=\"replayNext\">▶|</button>\r\n      <input type=\"range\" id=\"replayRange\" min=\"0\" max=\"0\" value=\"0\">\r\n      <span id=\"replayCounter\">0 / 0</span>\r\n    </div>\r\n    <div class=\"replay-body\">\r\n      <div class=\"replay-info\" id=\"replayInfo\"></div>\r\n      <div class=\"replay-trace\" id=\"replayTrace\"></div>\r\n    </div>\r\n  </div>\r\n</div>\r\n\r\n<div class=\"toast\" id=\"toast\"></div>";

export function openYiganScreen({ onExit } = {}) {
  // 【为什么要挡重复打开】入口可能被连点，叠出两套球桌就意味着
  //   两个 raf 循环、两份 pointerdown 监听，球的物理会互相打架。
  const existing = document.querySelector('.yg-root');
  if (existing) return { root: existing, reuse: true };

  const root = h('div', { class: 'yg-root' });
  root.innerHTML = TEMPLATE;

  // 全屏浮层：外壳的 topbar / tabbar 必须让位，否则两套 UI 叠在一起。
  document.body.classList.add('is-immersive');
  document.body.appendChild(root);

  let alive = true;

  // 【为什么要挂 window 而不是直接传参】game.js 是 IIFE，内部拿不到这一层的作用域。
  //   它结算时会调 window.__yiganOnOver，这里接住，记分并提交总分榜。
  window.__yiganOnOver = (result) => {
    if (!alive || !result) return;
    // 【为什么只记玩家 0（你）的分数】一杆清台是同机双人 / 人机对战，
    //   座位 1 可能是 AI。AI 的成绩没有意义，也不该进榜。
    const score = computeRunScore({
      mode: result.mode,
      winner: result.winner,
      difficulty: result.difficulty,
      shotIndex: result.shots,
      ballsTotal: result.ballsTotal,
    });
    recordBest('yigan', result.mode, score).catch(() => {});
    // 提交综合总分榜：本地已经记好了，云端失败不影响本局成绩。
    submitTotalScore({ extra: accountForBoard(), modded: false }).catch(() => {});
  };

  function exit() {
    if (!alive) return;
    alive = false;
    // 【为什么要调 appPause】游戏有自己的 raf 循环和 AI 定时器，
    //   不叫停的话退出后它们还在跑，下次进来就是两套同时在算。
    try { window.appPause && window.appPause(); } catch (e) { /* ignore */ }
    // 退出时停 BGM，否则回到列表页还在放台球的曲子。
    try { stopBgm(); } catch (e) { /* ignore */ }
    root.remove();
    document.body.classList.remove('is-immersive');
    onExit && onExit();
  }

  // 【为什么要把 exit 挂到 window】game.js 是 IIFE，拿不到这一层的作用域，
  //   右上角那个退出按钮的点击处理写在 game.js 里，只能通过这个钩子回到宿主。
  window.__yiganOnExit = () => exit();
  // 【为什么在 boot 之前注入昵称】game.js 的 seatName() 只在开局那一刻读一次
  //   （newGame 里建 G.players），晚一步就赶不上首局，球桌上还会是「你」。
  //   这里同步写 window，requestAnimationFrame 里的 boot 一定能读到。
  // 【为什么读不到就留空】未登录或云端读取失败时昵称是空串，
  //   game.js 见到空串会退回「你」，不会显示空白。
  try {
    const acc = getAccount();
    window.__yiganMyName = (acc && acc.nickname) || '';
  } catch (e) { window.__yiganMyName = ''; }


  // 【为什么延一帧再启动】root 刚插进 DOM，getBoundingClientRect 可能还是 0，
  //   这时 resizeCanvas() 量到的尺寸是错的，球桌会画成一条线。
  // 【为什么是 __yiganBoot 而不是等 load】game.js 已改成不自动启动
  //   （导入那一刻模板还不在 DOM 里），由这里显式叫醒。
  requestAnimationFrame(() => {
    if (!alive) return;
    try { window.__yiganBoot && window.__yiganBoot(); } catch (e) { console.error('[yigan] boot failed', e); }
    // 【BGM】台球桌要安静，但完全无声会显得没做完。
    //   这首是全站最克制的一首：没有鼓组，只有木击和弦乐长音。
    playBgm('yigan');
  });

  return { root, exit };
}
