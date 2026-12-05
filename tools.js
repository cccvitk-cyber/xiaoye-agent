/* 小葉 Agent — 工具池
   每個工具都是純函式（除了報修會寫 localStorage），回傳 { ok, data, note }。
   Agent 只能透過這些工具認識世界。 */

const TOOL_LOG_KEY = 'xiaoye.agent.orders';

function toolLog() {
  try {
    const raw = localStorage.getItem(TOOL_LOG_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function toolSave(list) {
  try {
    localStorage.setItem(TOOL_LOG_KEY, JSON.stringify(list));
  } catch (e) {
    /* 忽略 */
  }
}

/* 相對日期 → 星期幾 */
const REL_DAY = {
  '今天': 0, '明天': 1, '後天': 2, '大後天': 3,
  '週一': 0, '週二': 0, '週三': 0, '週四': 0, '週五': 0, '週六': 0, '週日': 0,
};

function resolveWeekday(when) {
  if (!when) return null;
  const t = String(when).trim();
  if (REL_DAY[t] !== undefined && t.startsWith('今')) {
    return { offset: 0, label: t };
  }
  if (t === '明天') return { offset: 1, label: t };
  if (t === '後天') return { offset: 2, label: t };
  if (t === '大後天') return { offset: 3, label: t };
  const m = t.match(/(?:週|星期|禮拜)([一二三四五六日天])/);
  if (m) {
    const map = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 0, '天': 0 };
    return { fixed: map[m[1]], label: t };
  }
  return null;
}

const Tools = {
  get_weekday({ when } = {}) {
    const r = resolveWeekday(when);
    if (!r) {
      return { ok: false, data: null, note: `我聽不懂「${when}」是哪一天，可以說「明天」「週三」這種說法嗎？` };
    }
    let idx;
    if (r.fixed !== undefined) {
      idx = r.fixed;
    } else {
      /* 專案內用固定的「今天」= 星期三，示範穩定 */
      const TODAY = 3;
      idx = (TODAY + r.offset) % 7;
    }
    const isSchoolDay = idx >= 1 && idx <= 5;
    return {
      ok: true,
      data: { weekday: idx, name: WEEKDAYS[idx], isSchoolDay, label: r.label },
      note: `${r.label}是${WEEKDAYS[idx]}${isSchoolDay ? '' : '（不上課）'}`,
    };
  },

  get_my_schedule({ day } = {}) {
    if (typeof day !== 'number') {
      return { ok: false, data: null, note: '我需要知道是星期幾，才能查你的課表。' };
    }
    const list = COURSE_TABLE.filter((c) => c.day === day);
    const periods = new Set();
    list.forEach((c) => c.period.forEach((p) => periods.add(p)));
    const busy = [...periods].sort((a, b) => a - b);
    const free = [];
    for (let p = 1; p <= 8; p++) if (!periods.has(p)) free.push(p);
    return {
      ok: true,
      data: { day, weekday: WEEKDAYS[day], courses: list, busy, free },
      note: list.length
        ? `${WEEKDAYS[day]}你有 ${list.length} 門課，第 ${busy.join('、')} 節要上課。`
        : `${WEEKDAYS[day]}你沒有課。`,
    };
  },

  find_free_rooms({ day, periods, minSeats = 0, building } = {}) {
    if (typeof day !== 'number') {
      return { ok: false, data: null, note: '我還沒有那天的資料，先幫我查一下是星期幾。' };
    }
    if (!Array.isArray(periods) || !periods.length) {
      return { ok: false, data: null, note: '我需要知道是第幾節課。' };
    }
    const list = ROOMS.filter((r) => {
      if (building && r.building !== building) return false;
      if (r.seats < minSeats) return false;
      return periods.every((p) => !OCCUPIED.has(`${r.room}|${day}|${p}`));
    }).sort((a, b) => b.seats - a.seats);

    const bname = building ? (BUILDINGS.find((b) => b.id === building)?.name || building) : '';
    return {
      ok: list.length > 0,
      data: list,
      note: list.length
        ? `${WEEKDAYS[day]}第 ${periods.join('、')} 節${bname ? '在' + bname : ''}，符合條件的有 ${list.length} 間。`
        : `${WEEKDAYS[day]}第 ${periods.join('、')} 節${bname ? '在' + bname : ''}找不到符合的教室。`,
    };
  },

  get_facility_hours({ name } = {}) {
    if (!name) return { ok: false, data: null, note: '要查哪一個設施？' };
    const hit = FACILITIES.find((f) => f.name.includes(name) || name.includes(f.name));
    return hit
      ? { ok: true, data: hit, note: `${hit.name}：平日 ${hit.weekday}，假日 ${hit.weekend}。` }
      : { ok: false, data: null, note: `我沒有「${name}」的開放時間資料。` };
  },

  create_repair_ticket({ building, room, category, desc } = {}) {
    if (!room || !category) {
      return { ok: false, data: null, note: '報修需要教室和類別（例如 A201、冷氣）。' };
    }
    const rule = REPAIR_RULES.find((r) => r.cat === category) || { base: 0.7, urgent: [] };
    const text = String(desc || '');
    const isUrgent = (rule.urgent || []).some((k) => text.includes(k));
    const urgency = isUrgent ? '高' : rule.base >= 0.9 ? '中' : '中';
    const id = 'WO-' + Date.now().toString().slice(-6);
    const list = toolLog();
    list.unshift({
      id, room, building: building || room[0], category, desc: text,
      urgency, status: '待處理',
      time: new Date().toLocaleString('zh-TW', { hour12: false }),
      confidence: Math.round(rule.base * 100),
    });
    toolSave(list);
    return {
      ok: true,
      data: { id, urgency, confidence: Math.round(rule.base * 100) },
      note: `工單 ${id} 已建立，優先級 ${urgency}。`,
    };
  },

  query_repair_status({ ticketId } = {}) {
    const list = toolLog();
    if (ticketId) {
      const hit = list.find((x) => x.id === ticketId);
      return hit
        ? { ok: true, data: hit, note: `${hit.id} 目前「${hit.status}」。` }
        : { ok: false, data: null, note: `查不到 ${ticketId} 這張工單。` };
    }
    return {
      ok: list.length > 0,
      data: list.slice(0, 5),
      note: list.length ? `你有 ${list.length} 張工單。` : '目前沒有報修紀錄。',
    };
  },

  search_faq({ keyword } = {}) {
    if (!keyword) return { ok: false, data: null, note: '想問哪一件事？' };
    const k = String(keyword);
    const hit = FAQ.find((f) => f.keys.some((x) => k.includes(x)) || f.q.includes(k));
    return hit
      ? { ok: true, data: hit, note: `找到「${hit.q}」的說明。` }
      : { ok: false, data: null, note: `我沒有「${keyword}」的行政說明。` };
  },
};

/* 給 UI 顯示的工具說明 */
const TOOL_META = {
  get_weekday: { label: '查日期', icon: '📅', args: ['when'] },
  get_my_schedule: { label: '查我的課表', icon: '🗓️', args: ['day'] },
  find_free_rooms: { label: '找空教室', icon: '🏫', args: ['day', 'periods', 'minSeats', 'building'] },
  get_facility_hours: { label: '查開放時間', icon: '🕘', args: ['name'] },
  create_repair_ticket: { label: '建立報修單', icon: '🔧', args: ['building', 'room', 'category', 'desc'] },
  query_repair_status: { label: '查報修狀態', icon: '📋', args: ['ticketId'] },
  search_faq: { label: '查行政說明', icon: '📖', args: ['keyword'] },
};
