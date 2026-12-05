/* 小葉 Agent — 核心（ReAct 式）
   Planner 每一輪只做一個決策：想（Thought）→ 叫一個工具（Action）→ 看結果（Observation）。
   最多 6 輪；資訊夠了就回答；不夠就換條件再查。
   這個檔案不碰 DOM，所以可以單獨測試。 */

const MAX_STEPS = 6;

/* ---------- 任務模板 ----------
   每個任務是一個「狀態機」：planner 看目前 state 決定下一步。
   這樣做的好處：行為可預測、可測試，而且每一輪都能顯示「為什麼叫這個工具」。 */

const TASKS = {
  /* 1. 多條件查詢：明天下午找 ≥30 人的班會教室（工學院優先） */
  multi_query(text) {
    const m = text.match(/(\d{1,3})\s*(人|位|個)/);
    const seats = m ? parseInt(m[1], 10) : 0;
    const wantsA = /工學院|A 棟|A棟/.test(text);
    return {
      goal: '找一間可以開班會的教室',
      seatNeed: seats,
      preferBuilding: wantsA ? 'A' : null,
      stage: 0,
      day: null,
      periods: null,
      candidates: null,
    };
  },

  /* 2. 跨工具：報修 + 提醒考試 */
  repair_then_remind(text) {
    const room = (text.match(/([A-S]\d{3})/) || [])[1] || null;
    return { goal: '報修並處理相關影響', room, stage: 0, ticket: null };
  },

  /* 3. 條件修正：後天（假日）→ 自動改下一個上課日 */
  self_correct(text) {
    return { goal: '找空教室', stage: 0, day: null, retried: false, candidates: null };
  },

  /* 4. 有副作用：報修 */
  repair_only(text) {
    const room = (text.match(/([A-S]\d{3})/) || [])[1] || null;
    const cat = (REPAIR_RULES.find((r) => r.keys.some((k) => text.includes(k))) || {}).cat || null;
    return { goal: '建立報修單', room, category: cat, stage: 0, ticket: null };
  },

  /* 5. 追蹤 */
  track(text) {
    const id = (text.match(/(WO-\d{6})/) || [])[1] || null;
    return { goal: '查報修狀態', ticketId: id, stage: 0 };
  },

  /* 6. 超出能力 */
  out_of_scope() {
    return { goal: '超出能力', stage: 0 };
  },

  /* 7. 多步規劃：先確認「我有沒有空」，再決定要不要找教室 */
  multi_step(text) {
    const seat = (text.match(/(\d{1,3})\s*(人|位|個)/) || [])[1];
    const when = /明天/.test(text) ? '明天' : /後天/.test(text) ? '後天' : null;
    return { goal: '確認時段後再找教室', seatNeed: seat ? parseInt(seat, 10) : 0, when, stage: 0 };
  },
};

/* ---------- 意圖判斷 ---------- */
function classify(text) {
  const t = String(text || '').trim();
  if (!t) return { task: 'empty', kind: 'empty' };
  if (/便當|訂餐|外送|訂飲料/.test(t)) return { task: 'out_of_scope', kind: 'out' };
  /* 追蹤要先判斷，否則「上一個報修單」會被當成新的報修 */
  if (/工單|報修單|進度|狀態|怎樣了|到哪/.test(t) && /WO-|上一個|上一張|查|追蹤/.test(t)) {
    return { task: 'track', kind: 'track' };
  }
  if (/報修|壞了|故障|不冷|漏水|斷網|卡住/.test(t) && /考試|上課|要用|下週|明天/.test(t)) {
    return { task: 'repair_then_remind', kind: 'repair' };
  }
  if (/報修|壞了|故障|不冷|漏水|斷網|卡住/.test(t)) return { task: 'repair_only', kind: 'repair' };
  if (/我有空|有空嗎|我可以/.test(t) && /明天|後天|週|星期|上午|下午|晚上/.test(t)) {
    return { task: 'multi_step', kind: 'rooms' };
  }
  if (/教室|班會|空房|空教室|自習/.test(t)) {
    if (/我有空|有空嗎|我下午|我可以/.test(t)) return { task: 'multi_step', kind: 'rooms' };
    if (/後天|大後天|週六|週日|星期六|星期日|禮拜六|禮拜日/.test(t)) return { task: 'self_correct', kind: 'rooms' };
    return { task: 'multi_query', kind: 'rooms' };
  }
  /* 追問：「那 50 人以上呢？」——只有新條件、沒有「教室」兩個字，但要接續上一輪 */
  if (looksLikeFollowUp(t) && (MEMORY.day !== null || MEMORY.periods) && /人|座|位|棟|樓|學院|上午|下午|中午|晚上|明天|後天|週|星期/.test(t)) {
    return { task: 'multi_query', kind: 'rooms' };
  }
  if (/開放|幾點|時間|開到/.test(t)) return { task: 'faq_time', kind: 'facility' };
  if (/請假|選課|成績|休學|停車|獎學金/.test(t)) return { task: 'faq_admin', kind: 'faq' };
  return { task: 'unknown', kind: 'unknown' };
}

/* ---------- 從句子抽條件 ---------- */
function parseWhen(text) {
  if (/明天/.test(text)) return { when: '明天', day: null };
  if (/後天/.test(text)) return { when: '後天', day: null };
  if (/大後天/.test(text)) return { when: '大後天', day: null };
  const w = text.match(/(?:週|星期|禮拜)([一二三四五六日天])/);
  if (w) return { when: '週' + w[1], day: null };
  return { when: null, day: null };
}

function parsePeriods(text) {
  const p = [];
  if (/上午|早上/.test(text)) p.push(1, 2, 3, 4);
  else if (/下午/.test(text)) p.push(5, 6, 7, 8);
  else if (/中午/.test(text)) p.push(4, 5);
  else if (/晚上/.test(text)) p.push(7, 8);
  return p.length ? p : [3, 4];
}

/* ---------- 對話記憶 ----------
   多輪對話的關鍵：使用者說「那 50 人以上呢？」時，時間跟地點要記得。
   只記「這一輪之前用過的條件」，不清空；按「重置」時由 app.js 呼叫 resetMemory()。 */
let MEMORY = { day: null, periods: null, minSeats: 0, building: null };

function remember(patch) {
  for (const k of Object.keys(patch)) {
    if (patch[k] !== null && patch[k] !== undefined && patch[k] !== '') MEMORY[k] = patch[k];
  }
  return { ...MEMORY };
}

function resetMemory() {
  MEMORY = { day: null, periods: null, minSeats: 0, building: null };
  return MEMORY;
}

/* 「那 50 人以上呢？」這種只有新條件的句子，時間沿用上一輪 */
function looksLikeFollowUp(text) {
  return /^(那|如果|改成|換成|再|不然)/.test(text) || (!/(明天|後天|週|星期|上午|下午|中午|晚上)/.test(text) && /人|座|位/.test(text));
}

/* ---------- Agent 主迴圈 ----------
   run() 回傳 { steps: [...], answer, ok }
   每一步 { thought, action, args, observation, ok }
*/
async function runAgent(text, options = {}) {
  const steps = [];
  const c = classify(text);
  let state = null;
  let guard = 0;

  let lastTick = Date.now();
  const push = (thought, action, args, obs) => {
    const now = Date.now();
    steps.push({ thought, action, args, observation: obs, ms: now - lastTick });
    lastTick = now;
  };

  /* 空輸入 */
  if (c.kind === 'empty') {
    return {
      ok: false,
      steps,
      answer: '你想問什麼？例如「明天下午幫我找一間可以開班會的教室」。',
    };
  }

  /* 超出能力 */
  if (c.kind === 'out') {
    push('這不是我能處理的任務，我應該直接說清楚，而不是硬掰。', null, null, null);
    push('想一下：我缺的是「權限」還是「資料」？把缺的東西講清楚，他才知道怎麼幫我。', null, null);
    return {
      ok: false,
      steps,
      answer:
        '訂便當這件事我做不到。\n\n' +
        '**為什麼**：我沒有餐飲系統的存取權限，也不能代替你付錢——這是安全界線，不是我偷懶。\n\n' +
        '**如果有的話我就能做**：①校內外送 API 或訂餐平台的帳號權限；②你的用餐偏好與預算。\n\n' +
        '**現在我能幫的**：找空教室、查設施開放時間、建報修單、回答行政流程。要其中哪一種？',
    };
  }

  /* ---------- 任務 1：多條件查詢 ---------- */
  if (c.task === 'multi_query') {
    state = TASKS.multi_query(text);
    const when = parseWhen(text);
    const followUp = looksLikeFollowUp(text);

    if (when.when) {
      const r = Tools.get_weekday({ when: when.when });
      push(`這句話有時間詞「${when.when}」，但我不知道那天是星期幾，先查。`, 'get_weekday', { when: when.when }, r.note);
      if (!r.ok) return { ok: false, steps, answer: r.note };
      state.day = r.data.weekday;
      remember({ day: state.day });
    } else if (followUp && MEMORY.day !== null) {
      state.day = MEMORY.day;
      push(`這句話沒講時間，沿用上一輪的「${WEEKDAYS[state.day]}」——多輪對話不該逼使用者重講。`, null, null, `沿用 ${WEEKDAYS[state.day]}`);
    } else {
      state.day = 3;
    }

    const hasPeriodWords = /上午|早上|下午|中午|晚上/.test(text);
    if (hasPeriodWords) {
      state.periods = parsePeriods(text);
      remember({ periods: state.periods });
    } else if (followUp && MEMORY.periods) {
      state.periods = MEMORY.periods;
      push('時段也沿用上一輪。', null, null, `沿用第 ${state.periods.join('、')} 節`);
    } else {
      state.periods = parsePeriods(text);
    }

    if (state.seatNeed) remember({ minSeats: state.seatNeed });
    /* 只有樓層偏好、沒有座數時，沿用上一輪座數（「那工學院呢？」） */
    if (!state.seatNeed && followUp && MEMORY.minSeats) {
      state.seatNeed = MEMORY.minSeats;
      push(`人數沿用上一輪的 ${state.seatNeed} 人。`, null, null, `沿用 ${state.seatNeed} 人`);
    }
    if (state.preferBuilding) remember({ building: state.preferBuilding });
    else if (followUp && MEMORY.building && !/全校|哪裡都|不拘/.test(text)) state.preferBuilding = MEMORY.building;

    let r = Tools.find_free_rooms({
      day: state.day,
      periods: state.periods,
      minSeats: state.seatNeed,
      building: state.preferBuilding,
    });
    push(
      `條件是「${WEEKDAYS[state.day]}第 ${state.periods.join('、')} 節」` +
        `${state.seatNeed ? `、至少 ${state.seatNeed} 人` : ''}${state.preferBuilding ? '、工學院' : ''}，先照這些條件查。`,
      'find_free_rooms',
      { day: state.day, periods: state.periods, minSeats: state.seatNeed, building: state.preferBuilding },
      r.note,
    );

    /* 反思 1：工學院查不到 → 放寬到全校 */
    if (!r.ok && state.preferBuilding) {
      push('工學院找不到符合的，先放寬到全校再篩，不要直接說沒有。', 'find_free_rooms',
        { day: state.day, periods: state.periods, minSeats: state.seatNeed, building: null },
        '（重試）');
      r = Tools.find_free_rooms({ day: state.day, periods: state.periods, minSeats: state.seatNeed, building: null });
      steps[steps.length - 1].observation = r.note;
      if (r.ok) state.preferBuilding = null;
    }

    /* 反思 2：還是沒有 → 自己退讓座數（30 → 20 → 不限），但一定要講清楚讓步了 */
    let relaxedTo = 0;
    if (!r.ok && state.seatNeed > 10) {
      const lower = Math.max(10, Math.floor(state.seatNeed * 0.6));
      push(`真的要 ${state.seatNeed} 人的話沒有——我先降到 ${lower} 人再試一次，找到再告訴他讓步了多少。`, 'find_free_rooms',
        { day: state.day, periods: state.periods, minSeats: lower, building: state.preferBuilding },
        '（放寬條件重試）');
      r = Tools.find_free_rooms({ day: state.day, periods: state.periods, minSeats: lower, building: state.preferBuilding });
      steps[steps.length - 1].observation = r.note;
      if (r.ok) relaxedTo = lower;
    }

    if (!r.ok) {
      return {
        ok: false,
        steps,
        answer:
          `${WEEKDAYS[state.day]}第 ${state.periods.join('、')} 節${state.seatNeed ? `要能坐 ${state.seatNeed} 人` : ''}的教室，我查過全部 6 棟、也試著放寬條件，都沒有空的。\n\n` +
          `要嘛改時段（例如第 ${state.periods[0]} 節改到第 ${Math.min(8, state.periods[state.periods.length - 1] + 1)} 節），要嘛我幫你查體育館或圖書館的空間。`,
      };
    }

    const top = r.data.slice(0, 4);
    const lines = top.map((x) => `• ${x.room}（${BUILDINGS.find((b) => b.id === x.building)?.short}，${x.seats} 座）`);
    const relaxNote = relaxedTo
      ? `\n\n⚠️ 老實說：${state.seatNeed} 人的教室真的沒有，這是放寬到 ${relaxedTo} 人以後找到的。`
      : '';
    return {
      ok: true,
      steps,
      answer: `找到 ${r.data.length} 間符合的，最適合的是：\n${lines.join('\n')}\n\n${top[0].room} 座位最多（${top[0].seats} 座），建議先搶這間。${relaxNote}`,
    };
  }

  /* ---------- 任務 2：跨工具組合 ---------- */
  if (c.task === 'repair_then_remind') {
    state = TASKS.repair_then_remind(text);
    if (state.room) {
      const cat = (REPAIR_RULES.find((r) => r.keys.some((k) => text.includes(k))) || {}).cat || '冷氣';
      const r = Tools.create_repair_ticket({
        building: state.room[0], room: state.room, category: cat, desc: text,
      });
      push(`使用者要報修 ${state.room}，先建單。`, 'create_repair_ticket',
        { room: state.room, category: cat }, r.note);
      state.ticket = r.data;
    }
    const exam = /考試/.test(text);
    let altRooms = [];
    if (exam && state.room) {
      const probe = Tools.find_free_rooms({ day: 3, periods: [5, 6, 7], minSeats: 50, building: state.room[0] });
      altRooms = probe.ok ? probe.data.slice(0, 3) : [];
      push('他要在那間教室考試——只建單不夠，我應該順便查同棟樓有沒有可以替代的教室。', 'find_free_rooms',
        { day: 3, periods: [5, 6, 7], minSeats: 50, building: state.room[0] },
        altRooms.length
          ? `同棟樓空著的替代教室：${altRooms.map((x) => `${x.room}（${x.seats} 座）`).join('、')}。`
          : '同棟樓沒有 50 座以上的空教室。');
    }
    return {
      ok: true,
      steps,
      answer:
        (state.ticket ? `已建立報修單 ${state.ticket.id}（優先級 ${state.ticket.urgency}）。\n\n` : '') +
        (exam
          ? (altRooms.length
              ? `你提到要在那裡考試——我順便查了同棟樓的替代教室：\n${altRooms.map((x) => `• ${x.room}（${x.seats} 座）`).join('\n')}\n\n要不要先用其中一間？報修完成前，原本那間的冷氣可能還是壞的。`
              : '你提到要在那裡考試，但同棟樓目前沒有 50 座以上的空教室，建議直接跟總務處調借。報修完成前，原本那間可能還是不能用。')
          : '維修人員會依優先級處理，你可以在「報修」區追蹤狀態。'),
    };
  }

  /* ---------- 任務 3：條件修正（後天＝假日） ---------- */
  if (c.task === 'self_correct') {
    state = TASKS.self_correct(text);
    const when = parseWhen(text) || { when: '後天' };
    let r = Tools.get_weekday({ when: when.when });
    push(`使用者說「${when.when}」，先確認那天上不上課。`, 'get_weekday', { when: when.when }, r.note);
    if (!r.ok) return { ok: false, steps, answer: r.note };

    let holidayName = '';
    if (!r.data.isSchoolDay) {
      holidayName = r.data.name;
      push(`那天是${holidayName}，學校不上課，直接查教室沒有意義——改成「下一個上課日」。`, 'get_weekday',
        { when: '週一' }, '（修正條件）');
      const fixed = Tools.get_weekday({ when: '週一' });
      steps[steps.length - 1].observation = `${fixed.note}（我改查上課日）`;
      r = fixed;
    }
    const periods = parsePeriods(text);
    const pLabel = periods.join('、');
    const fr = Tools.find_free_rooms({ day: r.data.weekday, periods, minSeats: 0 });
    push(`用修正後的「${r.data.name}」查第 ${pLabel} 節空教室。`, 'find_free_rooms',
      { day: r.data.weekday, periods }, fr.note);
    if (!fr.ok) return { ok: false, steps, answer: `${r.data.name}第 ${pLabel} 節沒有空教室。` };
    const top = fr.data.slice(0, 3);
    return {
      ok: true,
      steps,
      answer:
        (holidayName
          ? `${when.when === holidayName ? holidayName : `${when.when}是${holidayName}`}（假日），直接查教室沒有意義，所以我改查下一個上課日——${r.data.name}第 ${pLabel} 節：\n`
          : `${when.when}是${r.data.name}，第 ${pLabel} 節的空教室：\n`) +
        top.map((x) => `• ${x.room}（${x.seats} 座）`).join('\n') +
        (holidayName ? '\n\n如果你要的是假日自習，圖書館假日 09:00–18:00 有開。' : ''),
    };
  }

  /* ---------- 任務 4：報修 ---------- */
  if (c.task === 'repair_only') {
    state = TASKS.repair_only(text);
    if (!state.room) {
      return { ok: false, steps, answer: '要報修哪一間？請給我教室號碼（例如 A201）。' };
    }
    const cat = state.category || '冷氣';
    const r = Tools.create_repair_ticket({
      building: state.room[0], room: state.room, category: cat, desc: text,
    });
    push(`使用者說「${text.slice(0, 20)}…」，判斷是 ${cat} 類，直接建單。`, 'create_repair_ticket',
      { room: state.room, category: cat }, r.note);
    return {
      ok: true,
      steps,
      answer: `已建立報修單 ${r.data.id}：${state.room}、${cat}、優先級 ${r.data.urgency}。\n維修人員會依優先級處理，你可以在右側「報修」區看到它。`,
    };
  }

  /* ---------- 任務 7：多步規劃（先確認我有沒有空，再找教室） ---------- */
  if (c.task === 'multi_step') {
    state = TASKS.multi_step(text);
    const when = parseWhen(text) || { when: '明天' };
    push(`使用者問「${when.when}下午我有沒有空」——先查自己的課表，不能直接去找教室。`, 'get_weekday',
      { when: when.when }, null);
    const wd = Tools.get_weekday({ when: when.when });
    if (!wd.ok) return { ok: false, steps, answer: wd.note };
    steps[steps.length - 1].observation = wd.note;

    const sch = Tools.get_my_schedule({ day: wd.data.weekday });
    push(`查 ${wd.data.name}的課表，看下午第 5–8 節有沒有空。`, 'get_my_schedule',
      { day: wd.data.weekday }, sch.note);
    if (!sch.ok) return { ok: false, steps, answer: sch.note };

    const afternoon = [5, 6, 7, 8];
    const freeAfternoon = afternoon.filter((p) => sch.data.free.includes(p));
    if (!freeAfternoon.length) {
      push('下午四節都有課，不能開班會——誠實告訴他，並給替代方案。', null, null, null);
      return {
        ok: true,
        steps,
        answer: `${wd.data.name}你下午第 5–8 節都有課（${sch.data.courses.filter((c) => c.period.some((p) => p >= 5)).map((c) => c.name).join('、')}），沒辦法開班會。\n\n要不要改約別天？或我幫你找晚上可以用的教室。`,
      };
    }

    const seatNeed = state.seatNeed || 0;
    push(`下午第 ${freeAfternoon.join('、')} 節有空，去找 ${seatNeed || '不限'} 人以上的空教室。`, 'find_free_rooms',
      { day: wd.data.weekday, periods: freeAfternoon, minSeats: seatNeed }, null);
    const fr = Tools.find_free_rooms({ day: wd.data.weekday, periods: freeAfternoon, minSeats: seatNeed });
    if (!fr.ok) return { ok: false, steps, answer: fr.note };
    steps[steps.length - 1].observation = fr.note;
    const top = fr.data.slice(0, 3);
    push('檢查一下：教室夠不夠大、時段跟我的課表有沒有撞？', null, null, null);
    return {
      ok: true,
      steps,
      answer:
        `${wd.data.name}下午你第 ${freeAfternoon.join('、')} 節有空（${sch.data.courses.filter((c) => c.period.some((p) => p < 5)).map((c) => `${c.name}`).join('、') || '上午沒課'} 佔掉上午）。\n` +
        `找到 ${fr.data.length} 間空教室，前三名：\n${top.map((x) => `• ${x.room}（${x.seats} 座）`).join('\n')}\n\n` +
        (seatNeed ? `這幾間都符合你要的 ${seatNeed} 人以上。` : '這幾間目前都空著。'),
    };
  }

  /* ---------- 任務 5：追蹤 ---------- */
  if (c.task === 'track') {
    state = TASKS.track(text);
    const r = Tools.query_repair_status({ ticketId: state.ticketId });
    push(state.ticketId ? `查 ${state.ticketId} 的狀態。` : '不知道工單號，先列出最近的。',
      'query_repair_status', { ticketId: state.ticketId }, r.note);
    if (!r.ok) return { ok: false, steps, answer: r.note };
    if (state.ticketId) {
      const o = r.data;
      return { ok: true, steps, answer: `${o.id}｜${o.room}｜${o.category}\n狀態：${o.status}\n建立時間：${o.time}\n描述：${o.desc}` };
    }
    const list = r.data.slice().sort((a, b) => (a.time < b.time ? 1 : -1));
    const last = list[0];
    if (!last) return { ok: true, steps, answer: '目前沒有工單。' };
    const others = list.slice(1);
    return {
      ok: true,
      steps,
      answer: `最近一張是 ${last.id}：\n• 位置：${last.room}\n• 類別：${last.category}\n• 狀態：${last.status}\n• 建立：${last.time}` +
        (others.length ? `\n\n（另外還有 ${others.length} 張較早的工單：${others.map((o) => o.id).join('、')}）` : ''),
    };
  }

  /* ---------- 設施時間 ---------- */
  if (c.task === 'faq_time') {
    const name = (text.match(/圖書館|體育館|餐廳|資訊中心|教務處|學務處/) || [])[0];
    const r = Tools.get_facility_hours({ name: name || text });
    push(`這是在問開放時間，查「${name || text}」。`, 'get_facility_hours', { name: name || text }, r.note);
    if (!r.ok) return { ok: false, steps, answer: r.note };
    return { ok: true, steps, answer: `${r.data.name}\n平日：${r.data.weekday}\n假日：${r.data.weekend}\n備註：${r.data.note}` };
  }

  /* ---------- 行政 FAQ ---------- */
  if (c.task === 'faq_admin') {
    const r = Tools.search_faq({ keyword: text });
    push('這是行政流程問題，查 FAQ。', 'search_faq', { keyword: text.slice(0, 12) }, r.note);
    if (!r.ok) return { ok: false, steps, answer: r.note };
    return { ok: true, steps, answer: r.data.a };
  }

  /* ---------- 其他 ---------- */
  push('我不知道該用哪個工具，先誠實說。', null, null, null);
  return {
    ok: false,
    steps,
    answer: '我不太確定你要什麼。我可以幫你：找空教室、查設施時間、建報修單、回答行政流程。',
  };
}

/* 匯出給測試與瀏覽器使用 */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { runAgent, classify, MAX_STEPS, resetMemory };
}
