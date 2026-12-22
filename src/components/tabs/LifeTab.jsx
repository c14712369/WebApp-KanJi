import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../../store/appStore';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { lifeMonthLabel, formatAmount, fmtMoney, showToast, getFixedLifeMonthly, confirmDialog } from '../../lib/utils';
import { SALARY_DEFAULT_KEY, DAILY_EXP_KEY } from '../../lib/constants';
import AnimatedNumber from '../../lib/AnimatedNumber';
import IconRenderer from '../../lib/IconRenderer';
import { sortEntries, collapseTripEntries } from '../../lib/lifeGrouping';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { useLifeEntryActions } from '../../hooks/useLifeEntryActions';
import { computeSpendPace } from '../../lib/spendPace';
import { normalizeSalaryConfig, shouldApplySalaryToMonth, salaryDateForMonth, planSalaryUpdates, autoEntryId, canAutoFillMonth } from '../../lib/salarySchedule';
import { entryTripId, splitMonthSpend, matchesCatFilter, tripFilterId, tripIdFromFilter, summarizeTrip, pendingEntries, TRIP_COLOR } from '../../lib/trips';
import { spendOf } from '../../lib/share';
import { tripEntryDraft } from '../../lib/tripActions';
import { useTripContext } from '../../hooks/useTripContext';
import { useTripActions } from '../../hooks/useTripActions';
import LifeEntryRow from './LifeEntryRow';
import CalendarView from './CalendarView';
import EntrySheet from './EntrySheet';
import TripEntriesSheet from './TripEntriesSheet';
import '../../entry-sheet.css';

const localYm = () => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
};

// 進度條：從 0 滑動至目標寬度
function BarFill({ value, className, id }) {
  const [w, setW] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setW(value), 60);
    return () => clearTimeout(t);
  }, [value]);
  return <div id={id} className={className} style={{ width: `${w}%` }} />;
}

function StackedExpenseBar({ value, segments, id }) {
  const [width, setWidth] = useState(0);
  const total = segments.reduce((sum, segment) => sum + segment.amount, 0);

  useEffect(() => {
    const t = setTimeout(() => setWidth(value), 60);
    return () => clearTimeout(t);
  }, [value]);

  const summary = segments
    .map(segment => `${segment.label} ${Math.round((segment.amount / total) * 100)}%`)
    .join('、');

  return (
    <div
      id={id}
      className="expense-progress-stack"
      style={{ width: `${width}%` }}
      role="progressbar"
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow={Math.round(value)}
      aria-label={`總支出 ${Math.round(value)}%；${summary}`}
    >
      {segments.map(segment => {
        const share = total > 0 ? (segment.amount / total) * 100 : 0;
        return (
          <span
            key={segment.id}
            className="expense-progress-segment"
            style={{ flexBasis: `${share}%`, backgroundColor: segment.color }}
            title={`${segment.label}：NT$ ${formatAmount(Math.round(segment.amount))}（占支出 ${Math.round(share)}%）`}
            aria-hidden="true"
          />
        );
      })}
    </div>
  );
}

const LIFE_SECTIONS = [
  { id: 'overview', label: '本月總覽', icon: 'fa-gauge-high' },
  { id: 'exp', label: '收支明細', icon: 'fa-list-ul' },
  { id: 'cat', label: '收支分類', icon: 'fa-shapes' },
];


// ── Salary Modal ─────────────────────────────────────────────────────────────
function SalaryModal({ lifeIncomeCategories, lifeExpenses, updateLifeExpense, onSaved, onClose }) {
  const setDefaultSalary = useAppStore(s => s.setDefaultSalary);
  const saved = (() => { try { return JSON.parse(localStorage.getItem(SALARY_DEFAULT_KEY)); } catch { return null; } })();
  const [amount, setAmount] = useState(saved?.amount || '');
  const [catId,  setCatId]  = useState(saved?.catId  || lifeIncomeCategories[0]?.id || '');
  const [day,    setDay]    = useState(saved?.day    || 5);

  const handleSave = () => {
    if (!amount || Number(amount) <= 0) { showToast('請輸入薪資金額', 'error'); return; }
    // 新設定從儲存當月起生效：過往月份的薪資保持原樣，當月與之後的自動薪資逐筆更新
    const currentYm = localYm();
    const next = { amount: Number(amount), catId, day: parseInt(day), effectiveFrom: currentYm };
    const plan = planSalaryUpdates(lifeExpenses, saved, next, currentYm);
    setDefaultSalary(next);
    if (plan.length) console.log(`薪資設定更新 ${plan.length} 筆自動薪資（${currentYm} 起）:`, plan.map(p => p.id));
    plan.forEach(p => updateLifeExpense(p.id, p.patch));
    showToast(plan.length ? `預設薪資已儲存，已更新 ${plan.length} 筆` : '預設薪資已儲存');
    onSaved(); onClose();
  };
  const handleClear = async () => {
    if (!await confirmDialog({ title: '清除預設薪資', message: '確定要清除預設薪資設定嗎？', confirmText: '清除' })) return;
    setDefaultSalary(null);
    showToast('已清除'); onClose();
  };

  return (
    <div className="modal-overlay active" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 360 }} onPointerDown={e => e.stopPropagation()}>
        <div className="modal-header">
          <h3>薪資設定</h3>
          <button className="icon-btn" onClick={onClose}><i className="fa-solid fa-xmark"></i></button>
        </div>
        <div className="form-group">
          <label className="form-label">月薪金額</label>
          <input className="form-input" type="number" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0" />
        </div>
        <div className="form-group">
          <label className="form-label">收入分類</label>
          <select className="form-select" value={catId} onChange={e => setCatId(e.target.value)}>
            {lifeIncomeCategories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">每月幾號入帳</label>
          <input className="form-input" type="number" inputMode="numeric" min="1" max="28" value={day} onChange={e => setDay(e.target.value)} />
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <button className="btn btn-primary" style={{ flex: 2 }} onClick={handleSave}>
            <i className="fa-solid fa-check"></i> 儲存
          </button>
          <button className="btn btn-ghost" style={{ flex: 1 }} onClick={handleClear}>清除設定</button>
        </div>
      </div>
    </div>
  );
}

// ── Main LifeTab ─────────────────────────────────────────────────────────────
export default function LifeTab() {
  const {
    items,
    lifeExpenses, lifeCategories, lifeIncomeCategories,
    lifeBudgets, lifeCurrentMonth, paymentMethods, trips,
    lifePendingCatId,
    addLifeExpense, updateLifeExpense, setLifeCurrentMonth,
    setLifePendingCatId,
    setLifeCategories,
    activeTab, pendingAdd, setPendingAdd,
    ledgerReady, syncStatus,
  } = useAppStore();
  const { saveEntry, deleteEntry } = useLifeEntryActions();
  const tripCtx = useTripContext();
  const { decide } = useTripActions();

  // 手機版：月份切換列放進單列頁首（Header 的 #mobileHeaderSlot），不另外佔一列
  const isMobile = useMediaQuery('(max-width: 768px)');
  const [headerSlot, setHeaderSlot] = useState(null);
  useEffect(() => { setHeaderSlot(document.getElementById('mobileHeaderSlot')); }, []);

  const [selectedCatId, setSelectedCatId] = useState(null);
  const [sortMode,      setSortMode]      = useState('date-desc');
  const [lifeView,      setLifeView]      = useState('exp');
  const [expModal,      setExpModal]      = useState(null);
  const [newType,       setNewType]       = useState('expense');
  const [showSalary,    setShowSalary]    = useState(false);
  const [salaryVersion, setSalaryVersion] = useState(0); // 儲存薪資設定後重跑自動入帳
  const [filterType,    setFilterType]    = useState('all'); // 'all' | 'expense' | 'income'
  const [justSavedId,   setJustSavedId]   = useState(null);  // 剛存檔的那筆：聚焦並閃爍
  const [openTripId,    setOpenTripId]    = useState(null);  // 點擊收合列後打開的旅程明細抽屜
  const prefersReducedMotion = useReducedMotion();
  const ym = lifeCurrentMonth;

  // 選取的日曆日期：當月預設為今日，其他月份預設為 null（看整月）
  const [selectedCalDate, setSelectedCalDate] = useState(() => {
    const d = new Date();
    const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return ym === localYm() ? todayStr : null;
  });

  // 跨月切換時同步選定日期
  useEffect(() => {
    const d = new Date();
    const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (ym === localYm()) {
      setSelectedCalDate(todayStr);
    } else {
      setSelectedCalDate(null);
    }
  }, [ym]);

  // 新增的預設日期：明細頁的月曆選了哪天就記到那天（補記舊帳）；看不到月曆時交給抽屜預設（今天）
  const newEntryDraft = () => (lifeView === 'exp' && selectedCalDate ? { date: selectedCalDate } : {});

  // 底部導覽中間「＋」→ 開新增支出視窗（從其他分頁按也會先切過來再開）
  useEffect(() => {
    if (pendingAdd !== 'life') return;
    setPendingAdd(null);
    setNewType('expense');
    setExpModal(newEntryDraft());
  }, [pendingAdd]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleQuickAdd = (targetDate) => {
    if (navigator.vibrate) navigator.vibrate(50);
    setNewType('expense');
    setExpModal({ date: targetDate });
  };

  // When category filter is selected, automatically align type filter to expense
  useEffect(() => {
    if (selectedCatId !== null) {
      setFilterType('expense');
    }
  }, [selectedCatId]);

  // Apply cross-tab category filter (from AnalysisTab click)
  useEffect(() => {
    if (!lifePendingCatId) return;
    setSelectedCatId(lifePendingCatId);
    setLifeView('exp');
    setLifePendingCatId(null);
  }, [lifePendingCatId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Auto-apply salary ──
  // 跟雲端對過再補（可能已經有別台補好的）；每次同步成功也重看一次，剛從別台帶進來的設定才會生效
  const handledSalaryVersion = useRef(0);
  useEffect(() => {
    if (!ledgerReady) return;
    const force = salaryVersion !== handledSalaryVersion.current;   // 使用者剛按了儲存
    handledSalaryVersion.current = salaryVersion;
    try {
      const raw = JSON.parse(localStorage.getItem(SALARY_DEFAULT_KEY));
      if (!raw || raw.cleared) return;
      const currentYm = localYm();
      const s = normalizeSalaryConfig(raw, currentYm);
      // 舊設定補上生效月份後寫回，之後月份前進時才不會一直往後推
      if (s !== raw) localStorage.setItem(SALARY_DEFAULT_KEY, JSON.stringify(s));
      if (!shouldApplySalaryToMonth(s, ym, currentYm)) return;
      // 讀當下的資料，不用這次畫面的：同步剛帶進來的薪資還沒重畫時，會重複補一筆
      const { lifeExpenses: rows, deletedImportIds } = useAppStore.getState();
      const alreadyApplied = rows.some(e =>
        (e.date || '').startsWith(ym) && (e._autoSalary || e._salaryDefault)
      );
      if (alreadyApplied) return;
      const id = autoEntryId('salary', ym, deletedImportIds, { force });
      if (!id) return;
      addLifeExpense({
        id, type: 'income',
        categoryId: s.catId, amount: s.amount,
        date: salaryDateForMonth(ym, s.day),
        note: '薪資 (自動)', _autoSalary: true,
      });
    } catch {}
  }, [ym, salaryVersion, ledgerReady, syncStatus.at]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Auto-apply daily expenses ──
  useEffect(() => {
    if (!ledgerReady || !canAutoFillMonth(ym, localYm())) return;
    try {
      const list = JSON.parse(localStorage.getItem(DAILY_EXP_KEY) || '[]');
      list.forEach(rule => {
        const { lifeExpenses: rows, deletedImportIds } = useAppStore.getState();
        const id = autoEntryId(`daily_${rule.id}`, ym, deletedImportIds);
        if (id && !rows.some(e => e._autoDailyId === rule.id && (e.date || '').startsWith(ym))) {
          addLifeExpense({
            id, type: 'expense',
            categoryId: rule.catId, amount: rule.amount,
            date: ym + '-01', note: rule.name, _autoDailyId: rule.id,
          });
        }
      });
    } catch {}
  }, [ym, ledgerReady, syncStatus.at]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Computed stats ──
  const tInc   = lifeExpenses.filter(e => e.type === 'income' && (e.date || '').startsWith(ym)).reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const tExp   = Math.round(lifeExpenses.filter(e => e.type !== 'income' && (e.date || '').startsWith(ym)).reduce((s, e) => s + spendOf(e, tripCtx), 0));
  // 每月現金固定支出（信用卡項目已由 Gmail 記帳匯入明細、計在 tExp，不重複加）
  const fixedMonthly = Math.round(getFixedLifeMonthly(items, ym));
  const now      = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const pace     = computeSpendPace({ ym, today: todayIso, income: tInc, spent: tExp, fixed: fixedMonthly });
  const totalSpent = tExp + fixedMonthly;
  const remain   = pace.remain;
  const pct      = tInc > 0 ? Math.min(Math.round((totalSpent / tInc) * 100), 100) : 0;
  const timePct  = pace.isCurrentMonth ? Math.round((now.getDate() / new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()) * 100) : null;

  // ── Category summary：日常與旅程拆開（都是台幣）；分類與預算只算日常，旅程整趟合成一行 ──
  const monthSplit = splitMonthSpend(lifeExpenses, trips, ym, lifeCategories, tripCtx);
  const catSummary = monthSplit.daily.map(cat => {
    const spent  = cat.amount;
    const budget = lifeBudgets[cat.id + '|' + ym] || 0;
    return { ...cat, spent, budget, isOver: budget > 0 && spent > budget };
  });

  const uncategorizedSpent = monthSplit.uncategorized;
  const expenseSegments = [
    ...catSummary.map(cat => ({ id: cat.id, label: cat.name, color: cat.color, amount: cat.spent })),
    ...(uncategorizedSpent > 0 ? [{ id: 'uncategorized', label: '未分類', color: '#8A8A8A', amount: uncategorizedSpent }] : []),
    ...monthSplit.trips.map(t => ({ id: tripFilterId(t.id), label: `✈ ${t.name}`, color: TRIP_COLOR, amount: t.amount })),
    ...(fixedMonthly > 0 ? [{ id: 'fixed', label: '固定支出', color: '#64748B', amount: fixedMonthly }] : []),
  ];

  // ── Reward map ──
  const rewardMap = {};
  lifeExpenses.forEach(e => {
    if (e.type === 'income' && e._linkedExpenseId) {
      const m = (e.note || '').match(/\(([^)]*%)\)/);
      rewardMap[e._linkedExpenseId] = { amount: e.amount, rate: m ? m[1] : '' };
    }
  });

  // ── Filtered + sorted list ──
  // 同一天內：收入在前 → 依分類設定順序分組 → 同分類內備註同群的相鄰、依金額由大到小
  const catOrder = {};
  [...lifeIncomeCategories, ...lifeCategories].forEach((c, i) => { if (!(c.id in catOrder)) catOrder[c.id] = i; });
  const filterTripId = tripIdFromFilter(selectedCatId);
  // 未篩選的本月明細：月曆用來算「被篩選藏起幾筆」，避免篩選後誤以為那天沒記帳
  const monthEntries = lifeExpenses.filter(e =>
    (e.date || '').startsWith(ym) && !(e.type === 'income' && e._linkedExpenseId)
  );
  const sortedCalEntries = sortEntries(
    monthEntries.filter(e => {
      if (selectedCatId !== null && !matchesCatFilter(e, selectedCatId, trips, tripCtx)) return false;
      if (filterType !== 'all' && e.type !== filterType) return false;
      return true;
    }),
    { catOrder, dir: sortMode === 'date-desc' ? 'desc' : 'asc' }
  );
  // 篩選是旅程時不收合；其他情況先 sort 再收合，allEntries 也同步收合讓被藏起的筆數正確
  const calEntries = filterTripId ? sortedCalEntries : collapseTripEntries(sortedCalEntries, trips, tripCtx);
  const calAllEntries = filterTripId ? monthEntries : collapseTripEntries(monthEntries, trips, tripCtx);

  // 目前的篩選（分類優先，其次類型）→ 月曆把手列顯示成可移除的膠囊
  const selectedCatName = selectedCatId === null ? null
    : filterTripId ? (trips.find(t => t.id === filterTripId)?.name || '旅程')
    : (lifeCategories.find(c => c.id === selectedCatId)?.name || '分類');
  // 旅程用小飛機代替「只看」：旅程名通常較長，360px 寬時省下兩個字才放得下
  const filterLabel = filterTripId ? selectedCatName
    : selectedCatName ? `只看${selectedCatName}`
    : filterType === 'expense' ? '只看支出' : filterType === 'income' ? '只看收入' : null;
  const filterIcon = filterTripId ? 'fa-plane' : null;
  const clearFilters = () => { setSelectedCatId(null); setFilterType('all'); };

  // 存檔後聚焦該筆日期、捲過去並閃爍提示（跨月不動選取日期，也不捲動）
  const savedEntry = justSavedId ? lifeExpenses.find(e => e.id === justSavedId) : null;
  const savedTripId = savedEntry && savedEntry.type !== 'income' && !filterTripId
    ? entryTripId(savedEntry, trips, tripCtx)
    : null;
  const calJustSavedId = justSavedId
    ? (savedTripId && savedEntry.date ? `tripday_${savedTripId}_${savedEntry.date}` : justSavedId)
    : null;

  useEffect(() => {
    if (!justSavedId) return;
    const inViewMonth = !!(savedEntry?.date && savedEntry.date.startsWith(ym));
    let timer;
    if (inViewMonth) {
      setSelectedCalDate(savedEntry.date);
      timer = setTimeout(() => {
        document.querySelector(`[data-entry-id="${CSS.escape(calJustSavedId)}"]`)
          ?.scrollIntoView({ block: 'center', behavior: prefersReducedMotion ? 'auto' : 'smooth' });
      }, 120);
    }
    const t = setTimeout(() => setJustSavedId(null), 1600);
    return () => { if (timer) clearTimeout(timer); clearTimeout(t); };
  }, [justSavedId, calJustSavedId, savedEntry, ym, prefersReducedMotion]);

  // ── Month nav ──
  const changeMonth = (delta) => {
    if (navigator.vibrate) navigator.vibrate(50);
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setLifeCurrentMonth(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
    clearFilters();
  };

  // ── CRUD handlers ──
  // 存檔／刪除規則和旅程頁共用（hooks/useLifeEntryActions）
  const handleSaveExp = (entry) => {
    saveEntry(entry, { viewYm: ym });
    setJustSavedId(entry.id);
    setExpModal(null);
  };
  const handleDelete = deleteEntry;
  const openEdit = (entry) => { if (navigator.vibrate) navigator.vibrate(50); setExpModal(entry); };
  const openNew  = (type)  => { if (navigator.vibrate) navigator.vibrate(50); setNewType(type); setExpModal(newEntryDraft()); };

  // 月份切換列：桌面在頁內；手機搬進單列頁首，「本月」只在看別的月份時出現
  const inHeader = isMobile && !!headerSlot;
  const isThisMonth = ym === localYm();
  const openTrip = openTripId ? trips.find(t => t.id === openTripId) || null : null;
  const monthNav = (
    <div className={`month-nav life-month-nav${inHeader ? ' is-in-header' : ''}`}>
      <button className="icon-btn" onClick={() => changeMonth(-1)} aria-label="上個月"><i className="fa-solid fa-chevron-left"></i></button>
      <input
        type="month"
        className="form-input life-month-input"
        id="lifeMonthDisplay"
        aria-label="選擇月份"
        value={ym}
        onChange={e => {
          if (e.target.value) {
            setLifeCurrentMonth(e.target.value);
            clearFilters();
          }
        }}
        // 原生日曆小圖示已隱藏（避免和「回到本月」兩個日曆圖示並排），點月份文字直接叫出選擇器
        onClick={e => { try { e.currentTarget.showPicker?.(); } catch { /* 部分瀏覽器不支援 */ } }}
      />
      <button className="icon-btn" onClick={() => changeMonth(1)} aria-label="下個月"><i className="fa-solid fa-chevron-right"></i></button>
      {(!inHeader || !isThisMonth) && (
        <button
          className="btn btn-outline btn-sm life-month-today"
          onClick={() => {
            if (navigator.vibrate) navigator.vibrate(20);
            // 用本地時間，避免 UTC 在每月 1 號早上 8 點前算成上個月
            setLifeCurrentMonth(localYm());
            clearFilters();
          }}
          title="回到本月"
          aria-label="回到本月"
        >
          {/* 頁首版：按鈕本身是 44 高的透明點擊區，圓形外觀畫在這層 */}
          <span className="life-month-today-face" aria-hidden="true">
            <i className="fa-solid fa-calendar-day"></i>
          </span>
          <span className="life-month-today-label">本月</span>
        </button>
      )}
    </div>
  );

  return (
    <div className="tab-content life-tab-content">
      {/* Month nav：手機 portal 進頁首；離開生活頁的轉場期間不渲染，避免和下一頁標題疊在一起 */}
      {isMobile
        ? (headerSlot && activeTab === 'life' ? createPortal(monthNav, headerSlot) : null)
        : monthNav}

      {/* 手機看明細時收起（改由清單頂端「每月統計」進總覽／分類）；在總覽、分類時才出現，用來切回明細 */}
      <div className={`life-section-nav${lifeView === 'exp' ? ' is-exp-view' : ''}`} role="tablist" aria-label="生活費檢視">
        {LIFE_SECTIONS.map(section => {
          const active = lifeView === section.id;
          return (
            <button
              key={section.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`life-section-btn${active ? ' active' : ''}`}
              onClick={() => { if (navigator.vibrate) navigator.vibrate(20); setLifeView(section.id); }}
            >
              {active && (
                <motion.span
                  layoutId="life-section-indicator"
                  className="life-section-indicator"
                  transition={prefersReducedMotion ? { duration: 0 } : { type: 'tween', duration: 0.2, ease: [0.2, 0, 0, 1] }}
                />
              )}
              <span className="life-section-icon" aria-hidden="true"><i className={`fa-solid ${section.icon}`}></i></span>
              <span className="life-section-label">{section.label}</span>
            </button>
          );
        })}
      </div>

      {/* Life Hero Card */}
      <div className="life-hero-card" style={{ display: lifeView === 'overview' ? undefined : 'none' }} aria-hidden={lifeView !== 'overview'}>
        <div className="hero-main">
          <div className="hero-label">
            {pace.isCurrentMonth ? '本月還能花' : '生活費結餘'}
          </div>
          <div className={`hero-amount${remain < 0 ? ' stat-negative' : ' stat-positive'}`} id="lifeMonthRemain">
            {remain < 0 ? '−' : ''}NT$ <AnimatedNumber value={Math.abs(Math.round(remain))} format={v => formatAmount(v, 'income')} effect="scroll" />
          </div>
          {pace.isCurrentMonth && pace.status === 'over' && (
            <div className="hero-pace">
              <span className="pace-chip pace-over">已超支</span>
            </div>
          )}
          <div className="progress-wrap-hero">
            <div className={`progress-bar hero-progress${pct >= 100 ? ' is-over' : pct >= 80 ? ' is-high' : ''}`}>
              <StackedExpenseBar
                id="lifeOverallProgress"
                value={Math.min(pct, 100)}
                segments={expenseSegments}
              />
              {timePct !== null && <span className="time-marker" style={{ left: `${timePct}%` }} title={`本月已過 ${timePct}%`} />}
            </div>
            <span className={`progress-pct ${pct >= 100 ? 'over-budget' : pct >= 80 ? 'high' : ''}`} id="lifeOverallPct">支出 {pct}%</span>
          </div>
          {expenseSegments.length > 0 && (
            <div className="expense-progress-legend" aria-label="支出分類占比">
              {expenseSegments.map(segment => {
                // 以實際收入為分母，各分類加總 = 進度條的「支出 %」
                const share = tInc > 0 ? Math.round((segment.amount / tInc) * 100) : 0;
                return (
                  <span className="expense-progress-legend-item" key={segment.id} title={`NT$ ${formatAmount(Math.round(segment.amount))}`}>
                    <i style={{ backgroundColor: segment.color }} />
                    <span>{segment.label} {share}%</span>
                  </span>
                );
              })}
            </div>
          )}
        </div>
        <div className="hero-details">
          <div className="hero-detail-item">
            <div className="detail-label">
              <i className="fa-solid fa-hand-holding-dollar"></i> 實際收入
              <button className="icon-btn salary-settings-btn" onClick={() => { if (navigator.vibrate) navigator.vibrate(50); setShowSalary(true); }} title="設定預設薪資">
                <i className="fa-solid fa-gear"></i>
              </button>
            </div>
            <div className="detail-value stat-positive" id="lifeMonthBudget">NT$ <AnimatedNumber value={Math.round(tInc)} format={v => formatAmount(v, 'income')} effect="scroll" /></div>
          </div>
          <div className="hero-detail-item">
            <div className="detail-label"><i className="fa-solid fa-leaf"></i> 生活支出</div>
            <div className="detail-value stat-negative" id="lifeMonthSpent">NT$ <AnimatedNumber value={Math.round(monthSplit.dailyTotal)} format={fmtMoney} effect="scroll" /></div>
          </div>
          {monthSplit.tripTotal > 0 && (
            <div className="hero-detail-item">
              <div className="detail-label"><i className="fa-solid fa-plane"></i> 旅程支出</div>
              <div className="detail-value stat-negative">NT$ <AnimatedNumber value={Math.round(monthSplit.tripTotal)} format={fmtMoney} effect="scroll" /></div>
            </div>
          )}
          {fixedMonthly > 0 && (
            <div className="hero-detail-item">
              <div className="detail-label"><i className="fa-solid fa-money-bill-wave"></i> 固定支出</div>
              <div className="detail-value stat-fixed" id="lifeMonthFixed">NT$ <AnimatedNumber value={fixedMonthly} format={fmtMoney} effect="scroll" /></div>
            </div>
          )}
        </div>
      </div>

      {/* Shared container: 收支明細 / 預算分類 */}
      <div className={`life-shared-container life-shared-${lifeView}`} style={{ display: lifeView === 'overview' ? 'none' : undefined }} aria-hidden={lifeView === 'overview'}>
        <AnimatePresence mode="wait">
          {lifeView === 'exp' ? (
            <motion.div
              key="exp-view"
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -5 }}
              transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.2, ease: [0.2, 0, 0, 1] }}
              className="life-view-content active"
            >
              <div className="life-detail-panel" style={{ width: '100%' }}>
                {/* 分類篩選不再另起一列標題：和類型篩選一起顯示成月曆把手列的「只看○○ ✕」膠囊 */}
                <CalendarView
                  ym={ym}
                  entries={calEntries}
                  allEntries={calAllEntries}
                  filterLabel={filterLabel}
                  filterIcon={filterIcon}
                  onClearFilter={clearFilters}
                  selectedDate={selectedCalDate}
                  onSelectDate={setSelectedCalDate}
                  onQuickAdd={handleQuickAdd}
                  lifeCategories={lifeCategories}
                  lifeIncomeCategories={lifeIncomeCategories}
                  paymentMethods={paymentMethods}
                  rewardMap={rewardMap}
                  justSavedId={calJustSavedId}
                  onEdit={openEdit}
                  filterType={filterType}
                  setFilterType={setFilterType}
                  sortMode={sortMode}
                  setSortMode={setSortMode}
                  monthSummary={{ expense: tExp, income: tInc, remain, isCurrentMonth: pace.isCurrentMonth }}
                  tripCtx={tripCtx}
                  onOpenOverview={() => setLifeView('overview')}
                  onOpenTrip={(id) => setOpenTripId(id)}
                />
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="cat-view"
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -5 }}
              transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.2, ease: [0.2, 0, 0, 1] }}
              className="life-view-content active"
            >
              <div className="life-sidebar" style={{ width: '100%' }}>
                <div className="life-cat-list" style={{ overflowY: 'auto' }}>
                  <div className={`life-cat-row${selectedCatId === null ? ' active' : ''}`}
                    onClick={() => { if (navigator.vibrate) navigator.vibrate(50); setSelectedCatId(null); setLifeView('exp'); }}>
                    <div className="life-cat-row-left">
                      <div className="life-cat-dot" style={{ background: 'var(--text-muted)' }}></div>
                      <div className="life-cat-row-info"><div className="life-cat-row-name">全部支出</div></div>
                    </div>
                    <div className="life-cat-row-right">
                      <span className="life-cat-row-amt">NT$ <AnimatedNumber value={tExp} format={fmtMoney} /></span>
                    </div>
                  </div>
                  {catSummary.map(cat => {
                    const barPct = cat.budget > 0 ? Math.min(Math.round((cat.spent / cat.budget) * 100), 100) : 0;
                    return (
                      <div key={cat.id}
                        className={`life-cat-row${selectedCatId === cat.id ? ' active' : ''}${cat.isOver ? ' over-budget-row' : ''}`}
                        onClick={() => { if (navigator.vibrate) navigator.vibrate(50); setSelectedCatId(cat.id); setLifeView('exp'); }}>
                        <div className="life-cat-row-left">
                          <div className="life-cat-dot" style={{ background: cat.color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            {cat.icon && <IconRenderer name={cat.icon} size={14} color={cat.iconColor || "#fff"} />}
                          </div>
                          <div className="life-cat-row-info">
                            <div className="life-cat-row-name">{cat.name}</div>
                            {cat.budget > 0 && (
                              <div className="life-cat-mini-bar">
                                <BarFill
                                  className={`life-cat-mini-fill ${cat.isOver ? 'over' : barPct >= 80 ? 'high' : barPct >= 60 ? 'medium' : 'low'}`}
                                  value={barPct}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="life-cat-row-right">
                          <span className={`life-cat-row-amt${cat.isOver ? ' over text-danger' : ''}`}>NT$ <AnimatedNumber value={cat.spent} format={fmtMoney} /></span>
                          {cat.budget > 0 && <span className="life-cat-row-budget-hint">/ <AnimatedNumber value={cat.budget} format={fmtMoney} /></span>}
                          {cat.isOver && <i className="fa-solid fa-triangle-exclamation" style={{ color: 'var(--danger-color)', fontSize: '0.75rem' }}></i>}
                        </div>
                      </div>
                    );
                  })}
                  {/* 旅程：整趟一行，不計入分類預算；點了月曆只看這趟 */}
                  {monthSplit.trips.map(t => (
                    <div key={t.id}
                      className={`life-cat-row is-trip${selectedCatId === tripFilterId(t.id) ? ' active' : ''}`}
                      onClick={() => { if (navigator.vibrate) navigator.vibrate(50); setSelectedCatId(tripFilterId(t.id)); setLifeView('exp'); }}>
                      <div className="life-cat-row-left">
                        <div className="life-cat-dot" style={{ background: TRIP_COLOR, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <i className="fa-solid fa-plane" style={{ color: '#fff', fontSize: '0.62rem' }} aria-hidden="true"></i>
                        </div>
                        <div className="life-cat-row-info">
                          <div className="life-cat-row-name">{t.name}</div>
                          <div className="life-cat-row-sub">旅程・不計入分類預算</div>
                        </div>
                      </div>
                      <div className="life-cat-row-right">
                        <span className="life-cat-row-amt">NT$ <AnimatedNumber value={t.amount} format={fmtMoney} /></span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* FAB */}
      <button className="fab" onClick={() => openNew('expense')}>
        <i className="fa-solid fa-plus"></i>
      </button>

      {/* 旅程明細抽屜（層級 990/991，低於記一筆抽屜 998/999） */}
      <AnimatePresence>
        {openTrip && (
          <TripEntriesSheet
            key={`life-trip-entries-${openTrip.id}`}
            trip={openTrip}
            summary={summarizeTrip(openTrip, lifeExpenses, trips, lifeCategories, tripCtx)}
            pending={pendingEntries(openTrip, lifeExpenses, trips, tripCtx)}
            onClose={() => setOpenTripId(null)}
            onEditEntry={(entry) => setExpModal(entry)}
            onDecide={(entry, decision) => decide(entry, openTrip, decision)}
            onAddEntry={() => { setNewType('expense'); setExpModal(tripEntryDraft(openTrip, todayIso)); }}
            justSavedId={justSavedId}
            entrySheetOpen={expModal !== null}
            lifeCategories={lifeCategories}
            lifeIncomeCategories={lifeIncomeCategories}
            paymentMethods={paymentMethods}
          />
        )}
      </AnimatePresence>

      {/* 記一筆／編輯：底部抽屜（AnimatePresence 讓關閉時能滑下去） */}
      <AnimatePresence>
        {expModal !== null && (
          <EntrySheet
            key="entry-sheet"
            lifeCategories={lifeCategories}
            lifeIncomeCategories={lifeIncomeCategories}
            paymentMethods={paymentMethods}
            trips={trips}
            currentMonth={ym}
            initial={expModal.id ? expModal : { type: newType, ...expModal }}
            onClose={() => setExpModal(null)}
            onSave={handleSaveExp}
            onDelete={async (id) => { if (await handleDelete(id)) setExpModal(null); }}
          />
        )}
      </AnimatePresence>
      {showSalary && <SalaryModal lifeIncomeCategories={lifeIncomeCategories} lifeExpenses={lifeExpenses} updateLifeExpense={updateLifeExpense} onSaved={() => setSalaryVersion(v => v + 1)} onClose={() => setShowSalary(false)} />}
    </div>
  );
}
