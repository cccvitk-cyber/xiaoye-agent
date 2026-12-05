/* 小葉 Agent — UI 綁定
   只做三件事：把使用者輸入丟給 runAgent、把 steps 畫成軌跡、把答案放進對話。 */

const $ = (sel) => document.querySelector(sel);

const chatEl = $('#chat');
const traceEl = $('#trace');
const stepCountEl = $('#stepCount');
const composer = $('#composer');
const input = $('#q');

let busy = false;

/* ---------- 對話泡泡 ---------- */
function addMsg(role, text, opts = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + (role === 'user' ? 'user' : 'bot') + (opts.fail ? ' fail' : '');
  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.textContent = role === 'user' ? '🧑‍🎓' : '🍃';
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;
  wrap.append(avatar, bubble);
  chatEl.appendChild(wrap);
  chatEl.scrollTop = chatEl.scrollHeight;
}

/* ---------- 思考軌跡 ---------- */
function clearTrace() {
  traceEl.innerHTML = '';
  stepCountEl.textContent = '0 步';
}

function addStep(kind, title, body, meta) {
  const el = document.createElement('div');
  el.className = 'step ' + kind;
  const head = document.createElement('div');
  head.className = 'who';
  head.innerHTML =
    `<span class="dot ${kind}"></span>${title}` +
    (meta ? ` <span class="meta">${meta}</span>` : '');
  const b = document.createElement('div');
  b.className = 'body';
  b.innerHTML = body == null ? '' : body;
  el.append(head, b);
  traceEl.appendChild(el);
  traceEl.scrollTop = traceEl.scrollHeight;
  const n = traceEl.querySelectorAll('.step').length;
  stepCountEl.textContent = n + ' 步';
}

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

function renderSteps(steps, ok) {
  steps.forEach((s, i) => {
    const n = i + 1;
    /* Thought */
    addStep('thought', '想', esc(s.thought), `#${n}`);
    /* Action */
    if (s.action) {
      const args = s.args && Object.keys(s.args).length
        ? Object.entries(s.args)
            .filter(([, v]) => v !== null && v !== undefined && v !== '')
            .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('/') : v}`)
            .join(', ')
        : '';
      addStep('action', '行動', `<code>${s.action}</code>${args ? `　<span class="meta">(${esc(args)})</span>` : ''}`);
      /* Observation */
      if (s.observation) {
        addStep('observation', '看到結果', esc(s.observation));
      }
    }
  });
  addStep(ok ? 'answer' : 'fail', ok ? '回答' : '誠實說做不到', ok ? '已組出答案' : '不硬掰');
}

/* ---------- 主流程 ---------- */
async function handle(text) {
  const t = String(text || '').trim();
  if (!t || busy) return;
  busy = true;
  addMsg('user', t);
  clearTrace();

  const res = await runAgent(t);

  /* 逐筆渲染（延遲一點，讓使用者看到它在「想」） */
  const steps = res.steps || [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    const n = i + 1;
    addStep('thought', '想', esc(s.thought), `#${n}` + (s.ms != null ? ` · ${s.ms}ms` : ''));
    if (s.action) {
      const args = s.args && Object.keys(s.args).length
        ? Object.entries(s.args)
            .filter(([, v]) => v !== null && v !== undefined && v !== '')
            .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('/') : v}`)
            .join(', ')
        : '';
      addStep('action', '行動', `<code>${s.action}</code>${args ? `　<span class="meta">(${esc(args)})</span>` : ''}`);
      if (s.observation) addStep('observation', '看到結果', esc(s.observation));
    }
    await new Promise((r) => setTimeout(r, 240));
  }
  addStep(
    res.ok ? 'answer' : 'fail',
    res.ok ? '回答' : '誠實說做不到',
    res.ok ? '已組出答案，交給使用者' : '不硬掰，直接說清楚邊界',
  );
  addMsg('bot', res.answer, { fail: !res.ok });
  busy = false;
}

/* ---------- 事件 ---------- */
const autoGrow = () => {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 168) + 'px';
};
input.addEventListener('input', autoGrow);
input.addEventListener('keydown', (e) => {
  // Enter 送出，Shift+Enter 換行
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    composer.requestSubmit ? composer.requestSubmit() : composer.dispatchEvent(new Event('submit'));
  }
});

composer.addEventListener('submit', (e) => {
  e.preventDefault();
  const v = input.value.trim();
  input.value = '';
  autoGrow();
  if (v) handle(v);
});

document.querySelectorAll('.chip').forEach((btn) => {
  btn.addEventListener('click', () => handle(btn.dataset.q));
});

$('#btnReset').addEventListener('click', () => {
  chatEl.innerHTML = '';
  clearTrace();
  traceEl.innerHTML =
    '<div class="trace-empty"><div class="empty-icon">🧠</div>' +
    '<p>這裡會顯示它每一步想了什麼、叫了哪個工具、看到什麼結果。</p>' +
    '<p class="small">Agent 不是黑盒子——它的判斷要看得到、可以被討論。</p></div>';
  try { localStorage.removeItem('xiaoye.agent.orders'); } catch (e) {}
  if (typeof resetMemory === 'function') { resetMemory(); }
  greet();
});

const btnWide = $('#btnWide');
const isNarrow = () => window.innerWidth <= 900;

function syncWideLabel() {
  const l = document.querySelector('.layout');
  if (isNarrow()) {
    const on = l.classList.contains('focus');
    btnWide.textContent = on ? '⤡ 還原' : '⤢ 全螢幕';
    btnWide.title = on ? '還原（顯示思考軌跡）' : '全螢幕對話';
  } else {
    const on = l.classList.contains('wide');
    btnWide.textContent = on ? '⤡ 還原' : '⤢ 放大';
    btnWide.title = on ? '還原對話框' : '放大對話框';
  }
}

if (btnWide) {
  btnWide.addEventListener('click', () => {
    const l = document.querySelector('.layout');
    if (isNarrow()) {
      l.classList.toggle('focus');
      try { localStorage.setItem('xiaoye.agent.focus', l.classList.contains('focus') ? '1' : '0'); } catch (e) {}
    } else {
      l.classList.toggle('wide');
      try { localStorage.setItem('xiaoye.agent.wide', l.classList.contains('wide') ? '1' : '0'); } catch (e) {}
    }
    syncWideLabel();
  });

  try {
    const l = document.querySelector('.layout');
    if (isNarrow() && localStorage.getItem('xiaoye.agent.focus') === '1') l.classList.add('focus');
    if (!isNarrow() && localStorage.getItem('xiaoye.agent.wide') === '1') l.classList.add('wide');
    // 換過裝置時不要把桌面/手機的狀態互相帶過去
    if (isNarrow()) l.classList.remove('wide');
    if (!isNarrow()) l.classList.remove('focus');
  } catch (e) {}
  syncWideLabel();
  window.addEventListener('resize', () => { syncWideLabel(); });
}

/* ---------- 開場 ---------- */
function greet() {
  addMsg(
    'bot',
    '嗨，我是小葉 🍃 校園任務代理。\n\n你只要說一句話，我會自己拆條件、叫工具、看結果，不夠就換方式再查——過程中每一步都顯示在右邊。\n\n先試一個：「明天下午幫我找一間可以開班會的教室，要能坐 30 人以上。」',
  );
}

greet();
