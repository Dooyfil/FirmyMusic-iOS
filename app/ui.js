'use strict';
/* FirmyMusic 9.1 — ДРУЗЬЯ (песни друзей VK) + ОТДЕЛЬНЫЙ ПЛЕЕР: тап по
   мини-плееру в любой вкладке открывает полноэкранный плеер, смахивание
   вниз возвращает на вкладку. РЕДИЗАЙН (OBSIDIAN) + эквалайзер в фоне
   (граф держится живым, пока WebKit его не заморозит; иначе сырой элемент
   без EQ). Фикс фонового звука: два аудио-элемента (графовый/сырой).
   Вкладки: ГЛАВНАЯ / ПОИСК / МЕДИА / ДРУЗЬЯ / ЕЩЁ + мини-плеер; плеер и текст
   песни живут на Главной, отдельный плеер — оверлей поверх любой вкладки.
   Движок отдаёт state: currentTrack / positionMs / durationMs /
   playbackStatus / currentQueue / wave (см. music-player.js snapshot).
   4 способа входа: (1) логин+пароль (Kate direct grant — единственный
   дающий audio.* в 2026), (2) окно OAuth, (3) Safari + буфер обмена,
   (4) токен вручную. Токен ВСЕГДА проверяется через account.get ДО
   сохранения, вход по паролю дополнительно доказывает audio.get. */
(function(){
  const $ = (id)=>document.getElementById(id);
  const M = window.FirmyMusic;
  const F = window.firmy;

  /* ================= ловим ВСЕ ошибки JS =================
     Раньше исключение в обработчике убивало молча: интерфейс «живой»,
     но кнопки/списки не работают, а причина видна только в консоли,
     до которой на телефоне не добраться. Теперь каждая ошибка
     запоминается и показывается в «Диагностике» (Настройки). */
  window.__fmErrors = [];
  function fmErr(where, msg){
    try{
      window.__fmErrors.push(where + ': ' + msg);
      if(window.__fmErrors.length > 30) window.__fmErrors.shift();
    }catch{ /* noop */ }
  }
  window.fmErr = fmErr;
  window.addEventListener('error', function(e){
    fmErr('JS', String(e.message || 'ошибка') + ' @' + String(e.filename || '').split('/').pop() + ':' + (e.lineno || 0));
  });
  window.addEventListener('unhandledrejection', function(e){
    const r = (e && e.reason) || {};
    fmErr('Promise', r.message || String(r));
  });

  const screens = ['home','search','playlists','friends','settings'];
  let activeTab = 'home';
  let playerOpen = false;
  let searchResults = [];
  let lastListKind = 'my'; // 'my' | 'rec' | 'search' | 'fav' | 'history'
  let listNote = '';       // причина «список пуст» — переживает переключение вкладок

  /* ================= helpers ================= */
  function setTxt(el, v){ if(!el) return; const s=String(v); if(el.textContent!==s) el.textContent=s; }
  function fmtMs(ms){ try{ return M.fmtTime(ms); }catch{ return '0:00'; } }
  function fmtSec(s){ const t=Math.max(0,Math.round(Number(s)||0)); const m=Math.floor(t/60); const r=t%60; return m+':'+String(r).padStart(2,'0'); }
  function esc(s){ return String(s??'').replace(/[&<>"']/g, m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
  function clamp(v,a,b){ return Math.max(a, Math.min(b, v)); }
  function artSrc(t){
    if(!t) return null;
    let c = t.cover || t.artwork || t.thumbnail || null;
    if(Array.isArray(c)) c = c[0] && (c[0].src||c[0].url) || null;
    return c || null;
  }
  function isPlaying(st){ return st.playbackStatus === 'Playing'; }
  function srcTag(t){
    if(!t) return '—';
    const s = String(t.source||'').toLowerCase();
    if(s==='vk' || String(t.src||t.originalSrc||'').includes('vk')) return 'VK';
    if(s==='local' || String(t.src||t.originalSrc||'').startsWith('file')) return 'FILE';
    return s ? s.toUpperCase() : 'URL';
  }

  /* ================= вкладки + ОТДЕЛЬНЫЙ ПЛЕЕР (9.1) =================
     Тап по мини-плееру в ЛЮБОЙ вкладке поднимает полноэкранный оверлей
     #playerOverlay: карточка #playerCard переносится в него (все кнопки/
     синхронизация работают по ID — код ничего не дублирует). Смахивание
     вниз (или ⌄ / ручка) закрывает оверлей: карточка возвращается на
     Главную, а активной остаётся вкладка, с которой плеер открыли.
     showTab('player') — старый путь «показать плеер» после старта трека,
     теперь он ведёт в тот же отдельный плеер. */
  function showTab(name){
    if(name==='player'){ openPlayer(); return; }
    closePlayer();
    activeTab = name;
    screens.forEach(sc=>{
      const el = $('screen-'+sc);
      if(el) el.classList.toggle('active', sc===name);
      const btn = document.querySelector('.dock-btn[data-tab="'+sc+'"]');
      if(btn) btn.classList.toggle('active', sc===name);
    });
    if(name==='playlists') renderPlaylists();
    if(name==='search') renderSearchResults(searchResults);
    if(name==='home') renderHome();
    if(name==='friends') renderFriends();
  }
  function openPlayer(){
    const ov = $('playerOverlay'), card = $('playerCard'), slot = $('fpSlot');
    if(!ov || !card || !slot){ showTab('home'); return; } // нет оверлея — как раньше
    if(playerOpen) return;
    playerOpen = true;
    if(card.parentNode !== slot) slot.appendChild(card);
    ov.hidden = false;
    ov.setAttribute('aria-hidden','false');
    ov.style.transition = 'none';
    ov.style.transform = '';
    ov.style.opacity = '';
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      ov.style.transition = '';
      ov.classList.add('open');
    }));
  }
  function closePlayer(){
    if(!playerOpen) return;
    playerOpen = false;
    const ov = $('playerOverlay');
    if(!ov) return;
    ov.classList.remove('open');
    ov.style.transition = '';
    ov.style.transform = '';
    ov.style.opacity = '';
    ov.setAttribute('aria-hidden','true');
    setTimeout(()=>{
      // плеер успели открыть заново, пока шла анимация закрытия —
      // не прячем оверлей и не увозим карточку обратно (гонка 9.1)
      if(playerOpen) return;
      ov.hidden = true;
      const card = $('playerCard'), home = $('playerHomeSlot');
      if(card && home && card.parentNode !== home) home.appendChild(card);
    }, 360);
  }
  /* смахивание вниз закрывает отдельный плеер → возврат на вкладку */
  (function bindPlayerSwipe(){
    const ov = $('playerOverlay');
    if(!ov) return;
    let drag = null;
    ov.addEventListener('touchstart', (e)=>{
      if(!playerOpen || e.touches.length !== 1) return;
      const t = e.target;
      // жест НЕ начинаем с кнопок/ползунков — ими управляют пальцем
      if(t && t.closest && t.closest('input, button, .scrub, .pad, .chips, .vol-row, .sleep-bar')){ drag = null; return; }
      const slot = $('fpSlot');
      if(slot && slot.contains(t) && slot.scrollTop > 0){ drag = null; return; }
      drag = { y: e.touches[0].clientY, dy: 0 };
      ov.style.transition = 'none';
    }, { passive:true });
    ov.addEventListener('touchmove', (e)=>{
      if(!drag) return;
      const dy = e.touches[0].clientY - drag.y;
      if(dy <= 0){ // вверх — отдаём жест системе, пусть скроллится карточка
        drag = null; ov.style.transition=''; ov.style.transform=''; ov.style.opacity='';
        return;
      }
      if(e.cancelable) e.preventDefault(); // вниз тянем мы, а не скролл
      drag.dy = dy;
      ov.style.transform = 'translateY(' + dy + 'px)';
      ov.style.opacity = String(Math.max(.3, 1 - dy/560));
    }, { passive:false });
    const end = ()=>{
      if(!drag) return;
      const dy = drag.dy; drag = null;
      ov.style.transition = '';
      ov.style.transform = '';
      ov.style.opacity = '';
      if(dy > 100) closePlayer();
    };
    ov.addEventListener('touchend', end);
    ov.addEventListener('touchcancel', end);
    const fc = $('fpClose'); if(fc) fc.addEventListener('click', closePlayer);
    const fg = $('fpGrab'); if(fg) fg.addEventListener('click', closePlayer);
  })();
  document.querySelectorAll('.dock-btn[data-tab]').forEach(b=>b.addEventListener('click', ()=>showTab(b.dataset.tab)));

  /* ================= toast ================= */
  let toastTimer = null;
  function toast(msg){
    let el = document.getElementById('toast');
    if(!el){ el=document.createElement('div'); el.id='toast'; document.body.appendChild(el); }
    el.textContent = msg;
    el.style.opacity = '1';
    el.style.transform = 'translateX(-50%) translateY(0)';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(()=>{ el.style.opacity='0'; el.style.transform='translateX(-50%) translateY(10px)'; }, 2200);
  }
  window.toast = toast;

  /* ================= стеклянные модалки =================
     ВАЖНО: нативные prompt()/confirm() в WKWebView НЕ работают (молча
     возвращают null). Раньше это ломало «＋ НОВЫЙ» плейлист и удаление. */
  function modalOpen(html){
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = html;
    document.body.appendChild(back);
    return back;
  }
  function uiPrompt(opts){
    opts = opts || {};
    return new Promise(resolve=>{
      const back = modalOpen(
        '<div class="modal-card">'+
          '<div class="modal-title"></div>'+
          '<input class="field modal-input" enterkeyhint="done">'+
          '<div class="modal-btns">'+
            '<button class="ghost-btn m-no">Отмена</button>'+
            '<button class="solid-btn m-yes"></button>'+
          '</div>'+
        '</div>');
      const input = back.querySelector('input');
      back.querySelector('.modal-title').textContent = opts.title || '';
      back.querySelector('.m-yes').textContent = opts.ok || 'OK';
      input.placeholder = opts.placeholder || '';
      input.value = opts.value || '';
      const done = v => { back.remove(); resolve(v); };
      back.querySelector('.m-no').addEventListener('click', ()=>done(null));
      back.querySelector('.m-yes').addEventListener('click', ()=>done(input.value.trim() || null));
      back.addEventListener('click', e=>{ if(e.target===back) done(null); });
      input.addEventListener('keydown', e=>{ if(e.key==='Enter') done(input.value.trim() || null); });
      setTimeout(()=>{ try{ input.focus(); input.select(); }catch{} }, 60);
    });
  }
  function uiConfirm(opts){
    opts = opts || {};
    return new Promise(resolve=>{
      const back = modalOpen(
        '<div class="modal-card">'+
          '<div class="modal-title"></div>'+
          '<div class="modal-text"></div>'+
          '<div class="modal-btns">'+
            '<button class="ghost-btn m-no">Отмена</button>'+
            '<button class="danger-btn m-yes"></button>'+
          '</div>'+
        '</div>');
      back.querySelector('.modal-title').textContent = opts.title || '';
      back.querySelector('.modal-text').textContent = opts.text || '';
      back.querySelector('.m-yes').textContent = opts.ok || 'Удалить';
      const done = v => { back.remove(); resolve(v); };
      back.querySelector('.m-no').addEventListener('click', ()=>done(false));
      back.querySelector('.m-yes').addEventListener('click', ()=>done(true));
      back.addEventListener('click', e=>{ if(e.target===back) done(false); });
    });
  }
  window.uiPrompt = uiPrompt;
  /* Капча VK при входе по паролю: картинка + поле кода.
   Нативный prompt() в WKWebView не работает — своя модалка. */
  function uiCaptcha(imgUrl){
    return new Promise(resolve=>{
      const back = modalOpen(
        '<div class="modal-card">'+
          '<div class="modal-title">VK запросил капчу</div>'+
          '<div class="modal-text">Введи символы с картинки — и вход продолжится</div>'+
          '<img class="cap-img" alt="Капча VK">'+
          '<div class="cap-fallback"></div>'+
          '<input class="field modal-input" placeholder="Код с картинки" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done">'+
          '<div class="modal-btns">'+
            '<button class="ghost-btn m-no">Отмена</button>'+
            '<button class="ghost-btn m-capurl">Открыть в Safari</button>'+
            '<button class="solid-btn m-yes">ПРОДОЛЖИТЬ</button>'+
          '</div>'+
        '</div>');
      const img = back.querySelector('.cap-img');
      const fb = back.querySelector('.cap-fallback');
      const input = back.querySelector('input');
      const failLoad = ()=>{
        img.style.display = 'none';
        fb.style.display = 'block';
        fb.textContent = 'Картинка капчи не пришла в приложении. Открой её в Safari и введи код.';
      };
      if(imgUrl){
        img.src = imgUrl;
        img.addEventListener('error', failLoad);
      }else failLoad();
      // Кнопка «Открыть в Safari»: открывает URL капчи нативным мостом.
      back.querySelector('.m-capurl').addEventListener('click', ()=>{
        try{
          if(window.firmy && window.firmy.openExternal) window.firmy.openExternal(imgUrl);
          else if(imgUrl) window.open(imgUrl, '_blank');
        }catch{}
      });
      const done = v => { back.remove(); resolve(v); };
      back.querySelector('.m-no').addEventListener('click', ()=>done(null));
      back.querySelector('.m-yes').addEventListener('click', ()=>done(input.value.trim() || null));
      back.addEventListener('click', e=>{ if(e.target===back) done(null); });
      input.addEventListener('keydown', e=>{ if(e.key==='Enter') done(input.value.trim() || null); });
      setTimeout(()=>{ try{ input.focus(); }catch{} }, 80);
    });
  }
  window.uiCaptcha = uiCaptcha;
  window.uiConfirm = uiConfirm;

  /* ================= favorites ================= */
  const FAV_KEY = 'fm3-favorites';
  let favs = [];
  try{ favs = JSON.parse(localStorage.getItem(FAV_KEY)||'[]') || []; }catch{ favs = []; }
  function saveFavs(){ try{ localStorage.setItem(FAV_KEY, JSON.stringify(favs.slice(0,500))); }catch{} }
  function favIdx(id){ return favs.findIndex(t=>String(t.id)===String(id)); }
  function currentTrackOf(){ const st=M.getState(); return st.currentTrack || null; }
  function renderHeart(){
    const t = currentTrackOf();
    const on = !!(t && t.id!=null && favIdx(t.id)>=0);
    const b=$('btnLike'); if(!b) return;
    b.classList.toggle('on', on);
    $('likeIcon').textContent = on ? '♥' : '♡';
  }
  function toggleFav(){
    const t = currentTrackOf();
    if(!t || t.id==null){ toast('Сначала включи трек'); return; }
    const i = favIdx(t.id);
    if(i>=0){ favs.splice(i,1); toast('Убрано из избранного'); }
    else { favs.unshift({ id:t.id, title:t.title||'', artist:t.artist||'', cover:artSrc(t), duration:Number(t.duration)||0, src:t.src||t.originalSrc||'', originalSrc:t.originalSrc||t.src||'', album:t.album||'', source:t.source||'vk' }); toast('В избранное ♥'); }
    saveFavs();
    renderHeart();
  }

  /* ================= sleep timer ================= */
  const SLEEP_STEPS = [0,15,30,60,90];
  let sleepAt = 0, sleepMinutes = 0, sleepTimer = null;
  function clearSleep(silent){
    if(sleepTimer){ clearTimeout(sleepTimer); sleepTimer=null; }
    sleepAt = 0; sleepMinutes = 0;
    updateSleepUI();
    if(!silent) toast('Таймер сна выключен');
  }
  function armSleep(minutes){
    clearSleep(true);
    sleepMinutes = minutes;
    sleepAt = Date.now() + minutes*60000;
    sleepTimer = setTimeout(async ()=>{
      try{ if(isPlaying(M.getState())) await M.pause(); }catch{}
      sleepAt = 0; sleepMinutes = 0; sleepTimer = null;
      updateSleepUI();
      toast('Таймер сна: пауза ☾');
    }, minutes*60000);
    updateSleepUI();
    toast('Таймер сна: '+minutes+' мин');
  }
  function cycleSleep(){
    const next = SLEEP_STEPS[(SLEEP_STEPS.indexOf(sleepMinutes)+1) % SLEEP_STEPS.length];
    if(next===0) clearSleep(); else armSleep(next);
  }
  function updateSleepUI(){
    const bar=$('sleepBar'), label=$('sleepLabel');
    if(!bar||!label) return;
    if(!sleepAt){ bar.hidden = true; label.textContent = 'СОН'; return; }
    const left = Math.max(0, sleepAt - Date.now());
    const m = Math.floor(left/60000), s = Math.floor((left%60000)/1000);
    bar.hidden = false;
    $('sleepInfo').textContent = 'Пауза через ' + m + ':' + String(s).padStart(2,'0');
    label.textContent = 'СОН ' + m + 'М';
  }
  setInterval(()=>{ if(sleepAt) updateSleepUI(); }, 1000);

  /* ================= VK: статус ================= */
  async function refreshVkStatus(){
    try{
      const st = await F.getVKStatus();
      const connected = !!st.connected;
      const idPart = st.userId ? (' · id'+st.userId) : '';
      $('vkStatusText').textContent = connected ? ('VK подключён'+idPart) : 'VK не подключён';
      $('vkStatusFull').textContent = connected ? ('Подключён (id: '+(st.userId||'—')+') · токен сохранён') : 'Не подключён — выбери способ ниже';
      $('btnVkLabel').textContent = connected ? 'VK ✓' : 'Вход';
      $('btnVk2Label').textContent = connected ? 'Переподключить' : 'Войти';
      $('btnVk').classList.toggle('connected', connected);
      const lo=$('btnLogout'); if(lo) lo.style.opacity = connected ? '1' : '.45';
    }catch(e){ console.warn('vkStatus', e); }
  }

  // Лечение VK (см. blessVk) отработало в фоне — сообщаем ровно один раз.
  function blessToast(){
    if(!window.__fmBlessFixed) return;
    window.__fmBlessFixed = false;
    toast('✅ VK: токен вылечен — права на музыку возвращены');
  }

  async function autoLoadMusic(){
    showTab('search');
    $('searchList').innerHTML = '<div class="empty loading">Загружаю твою музыку из VK…</div>';
    let items = [];
    const errs = [];
    try{ const res = await F.remoteMusicMyTracks(100, 0); items = res.items || []; }
    catch(e){ const m = String((e && e.message) || e); errs.push('мои треки: ' + m); fmErr('myTracks', m); console.warn('myTracks', e); }
    if(!items.length){
      try{
        const r2 = await F.remoteMusicRecommendations(80);
        items = (r2 && r2.items) || [];
        if(!items.length && r2 && r2.ok === false && r2.error) errs.push('рекомендации: ' + r2.error);
      }catch(e){ const m = String((e && e.message) || e); errs.push('рекомендации: ' + m); fmErr('recs', m); console.warn('recs', e); }
    }
    searchResults = items;
    lastListKind = 'my';
    if(items.length){
      renderSearchResults(items);
      toast('VK подключён · загружено треков: ' + items.length);
      blessToast();
      try{ await M.playTrack(items[0], items); showTab('player'); }
      catch(e){ const m = String((e && e.message) || e); fmErr('autoplay', m); console.warn('autoplay', e); showTab('search'); }
      return;
    }
    // Пусто — показываем ПРИЧИНУ, а не безликое «Ничего не найдено».
    listNote = (errs.length ? errs.join('<br>') : 'VK ответил пустым списком треков (0 песен).') +
      '<br><br><span class="dim">Настройки → ДИАГНОСТИКА: пришли скриншот оттуда.</span>';
    renderSearchResults([]);
    toast(errs.length ? ('⚠ ' + errs[0]).slice(0, 70) : 'VK: треки не найдены');
  }

  /* ================= ВХОД: 3 способа ================= */

  // Способ 1 — окно авторизации прямо в приложении (SFSafariViewController / веб-вью)
  async function doLogin(){
    const btn = $('btnVk');
    const btn2 = $('btnVk2');
    const label = $('btnVkLabel');
    const prev = label ? label.textContent : '';
    if(btn) btn.disabled = true;
    if(btn2) btn2.disabled = true;
    if(label) label.textContent = 'Открываю VK…';
    try{
      const r = await F.loginVK();
      if(r && r.ok){
        const v = await (F.verifyVK ? F.verifyVK() : {ok:true});
        await refreshVkStatus();
        if(v && v.ok){ toast('VK подключён ✓'); await autoLoadMusic(); }
        else {
          // токен мёртв — bridge уже очистил сессию, честно сообщаем и НЕ грузим музыку
          toast('⚠ ' + ((v && v.error) || 'Не удалось проверить VK — войди заново'));
        }
      }
      else if(r && r.error) toast(r.error);
    }catch(e){ try{ toast((e && e.message) || String(e)); }catch{} }
    finally{
      // Кнопки и подпись ВСЕГДА возвращаются — иначе вход «умирает» навсегда.
      if(label) label.textContent = prev;
      try{ await refreshVkStatus(); }catch{}
      if(btn) btn.disabled = false;
      if(btn2) btn2.disabled = false;
    }
  }
  $('btnVk').addEventListener('click', doLogin);
  $('btnVk2').addEventListener('click', doLogin);

  // Способ 1 — ЛОГИН И ПАРОЛЬ (Kate Mobile direct grant): единственный путь,
  // дающий токен с правами audio.* в 2025–2026 (OAuth → error 3, см. bridge.js).
  async function doPassLogin(){
    const btn = $('btnPassLogin');
    const label = $('btnPassLoginLabel');
    const loginEl = $('passLogin'), passEl = $('passInput');
    const login = (loginEl && loginEl.value || '').trim();
    const pass = (passEl && passEl.value || '');
    if(!login || !pass) return toast('Введи логин и пароль VK');
    if(btn) btn.disabled = true;
    if(label) label.textContent = 'ПРОВЕРЯЮ…';
    try{
      let r = await F.loginVKPass(login, pass, '', '', '');
      // VK может цепочкой требовать подтверждение (2FA) или капчу —
      // повторяем вход, пока VK не примет (лимит раундов, чтобы не зациклиться).
      for(let round = 0; round < 5 && r && !r.ok && (r.needCode || r.needCaptcha); round++){
        if(r.needCode){
          const code = await uiPrompt({ title:'VK запросил код подтверждения', placeholder:'Код из SMS или приложения', ok:'ПРОДОЛЖИТЬ' });
          if(!code){ toast('Нужен код 2FA — вход отменён'); return; }
          r = await F.loginVKPass(login, pass, code, '', '');
        }else{
          // Капча: показываем картинку, пользователь вводит код —
          // затем повторяем grant с captcha_sid + captcha_key.
          const cap = await uiCaptcha(r.captchaImg);
          if(!cap){ toast('Нужна капча — вход отменён'); return; }
          r = await F.loginVKPass(login, pass, '', r.captchaSid, cap);
        }
      }
      if(r && !r.ok && (r.needCode || r.needCaptcha)) return toast('⚠ VK продолжает спрашивать подтверждение — попробуй позже');
      if(!r || !r.ok) return toast('⚠ ' + ((r && r.error) || 'Не удалось войти'));
      await refreshVkStatus();
      if(r.audioOk){
        if(passEl) passEl.value = '';
        toast('VK подключён ✓ (id: ' + (r.userId || '?') + ') — музыка доступна');
        await autoLoadMusic();
      } else {
        // токен сохранён, но audio закрыт — честно сообщаем причину
        toast('⚠ ' + (r.warn || 'Токен сохранён, но музыка VK недоступна'));
      }
    }catch(e){ try{ toast('⚠ ' + ((e && e.message) || e)); }catch{} }
    finally{
      if(btn) btn.disabled = false;
      if(label) label.textContent = 'ВОЙТИ ПО ПАРОЛЮ';
      try{ await refreshVkStatus(); }catch{}
    }
  }
  const bpl = $('btnPassLogin'); if(bpl) bpl.addEventListener('click', doPassLogin);
  const pi = $('passInput');
  if(pi) pi.addEventListener('keydown', e=>{ if(e.key==='Enter') doPassLogin(); });
  const pl = $('passLogin');
  if(pl) pl.addEventListener('keydown', e=>{ if(e.key==='Enter'){ e.preventDefault(); const p=$('passInput'); if(p) p.focus(); } });

  // Способ 2 — вход через Safari: открываем OAuth → пользователь копирует
  // адресную строку → возвращает и жмёт «Вставить» (или «СОХРАНИТЬ ТОКЕН»)
  const VK_OAUTH_URL = 'https://oauth.vk.com/authorize?client_id=2685278&redirect_uri=https://oauth.vk.com/blank.html&response_type=token&scope=audio,offline&display=touch&v=5.131';
  $('btnLoginBrowser').addEventListener('click', ()=>{
    try{
      F.openExternal(VK_OAUTH_URL);
      toast('Safari открыт → войди → скопируй адресную строку');
    }catch(e){ toast('Не удалось открыть Safari'); }
  });
  $('btnClip').addEventListener('click', async ()=>{
    const btn = $('btnClip');
    btn.disabled = true; btn.textContent = '…';
    try{
      const clip = await F.clipboardGet();
      if(!clip || !String(clip).trim()){ toast('Буфер пуст — скопируй адресную строку VK'); return; }
      $('tokenInput').value = String(clip).trim();
      await saveTokenFlow();
    }catch(e){ toast(e.message||String(e)); }
    finally{ btn.disabled = false; btn.textContent = 'Вставить'; }
  });

  // Способ 3 — токен вручную. ВАЖНО: checkToken валидирует через account.get
  // ДО записи в настройки — мусорный токен не затирает аккаунт.
  async function saveTokenFlow(){
    try{
      const raw = $('tokenInput').value.trim();
      if(!raw) return toast('Вставь токен или ссылку');
      const chk = await F.checkToken(raw);
      if(!chk || !chk.ok) return toast('⚠ ' + ((chk && chk.error) || 'Токен не прошёл проверку'));
      const r = await F.setVKCredentials(chk.token, chk.userId || '');
      if(r && r.ok===false) return toast(r.error||'Не удалось сохранить токен');
      $('tokenInput').value = '';
      await refreshVkStatus();
      toast('Токен сохранён ✓ (id: '+(chk.userId||'—')+')');
      await autoLoadMusic();
    }catch(e){ toast('⚠ ' + ((e && e.message) || e)); }
  }
  $('btnSaveToken').addEventListener('click', saveTokenFlow);
  $('btnLogout').addEventListener('click', async ()=>{
    await F.setVKCredentials('', '');
    $('tokenInput').value = '';
    await refreshVkStatus();
    toast('VK отключён — токен удалён');
  });
  if(F.onSettingsChanged) F.onSettingsChanged(()=>{ refreshVkStatus(); });

  /* ================= now playing ================= */
  function renderNowPlaying(st){
    const t = st.currentTrack;
    const title = (t && t.title) || st.title || 'Ничего не играет';
    const artist = (t && t.artist) || st.artist || 'Найди трек в поиске';
    if($('nowTitle').textContent !== title){
      const box=$('nowCover'); box.style.animation='none'; void box.offsetHeight; box.style.animation='';
    }
    setTxt($('nowTitle'), title);
    setTxt($('nowArtist'), artist);

    const cover = artSrc(t) || (typeof st.artwork==='string' ? st.artwork : null);
    const cov = $('nowCover');
    const g = $('nowGlow');
    if(cover){
      if(cov.dataset.src !== cover){
        cov.innerHTML = '<img src="'+esc(cover)+'" alt="">';
        cov.dataset.src = cover;
      }
      // свечение обновляем ТОЛЬКО при смене обложки — раньше это делалось
      // 4 раза в секунду и заставляло WebKit перерисовывать размытый слой
      if(g && g.dataset.src !== cover){
        g.style.background = "url('"+String(cover).replace(/'/g,"\\'")+"') center/cover no-repeat";
        g.style.opacity = '.8';
        g.dataset.src = cover;
      }
    } else {
      if(cov.dataset.src){ cov.innerHTML = '<span class="art-note">♪</span>'; cov.dataset.src=''; }
      if(g && g.dataset.src !== ''){
        g.style.background = 'linear-gradient(135deg, rgba(235,236,240,.35), rgba(150,154,164,.22))';
        g.style.opacity = '.6';
        g.dataset.src = '';
      }
    }

    const playing = isPlaying(st);
    const stopped = !t;
    // body.playing — CSS-хук для эффектов (вращение ореола, блеск обложки,
    // дыхание) — они же ЗАМОРАЖИВАЮТСЯ на паузе, экономя батарею.
    document.body.classList.toggle('playing', playing);
    const playIcon = $('playIcon');
    if (playIcon) playIcon.textContent = playing ? '⏸' : '▶';
    $('btnPlay').classList.toggle('is-playing', playing);
    const scr = $('screen-player'); if(scr) scr.classList.toggle('is-playing', playing);
    setTxt($('tagState'), stopped ? 'СТОП' : (playing ? 'ИГРАЕТ' : 'ПАУЗА'));
    $('tagState').classList.toggle('live', playing);
    // живая подпись шапки плеера: понятно, играет сейчас или нет
    const plabel = $('pLiveLabel');
    if(plabel) setTxt(plabel, playing ? 'СЕЙЧАС ИГРАЕТ' : (stopped ? 'НИЧЕГО НЕ ИГРАЕТ' : 'ПАУЗА'));
    const pdot = $('pLiveDot');
    // запись в стиль грепает перерисовку — только при реальном изменении
    if(pdot){
      const pdv = playing ? '1' : '.3';
      if(pdot.style.opacity !== pdv) pdot.style.opacity = pdv;
    }
    const pbp = $('pbPlay');
    if(pbp) setTxt(pbp, playing ? 'ПАУЗА' : 'ИГРАТЬ');
    setTxt($('tagSrc'), srcTag(t));
    $('btnShuffle').classList.toggle('active', !!st.shuffle);
    $('btnRepeat').classList.toggle('active', !!st.repeat && st.repeat!=='off');
    setTxt($('repeatIcon'), st.repeat==='one' ? '1' : '');
    setTxt($('speedLabel'), (st.speed||1)+'x');
    const sp=$('speedSelect'); if(sp) sp.value = String(st.speed||1);

    const volPct = Math.round((st.volume ?? 1)*100);
    const vol=$("vol");
    // флаг перетаскивания — У КАЖДОГО слайдера свой: раньше общий
    // __volDragging залипал и второй слайдер переставал обновляться.
    // Значения/стили пишем ТОЛЬКО при изменении — раньше 4 раза в секунду.
    if(vol && !vol._dragging){
      if(Number(vol.value)!==volPct) vol.value = volPct;
      const vp = (clamp(volPct,0,1000)/10)+'%';
      if(vol.style.getPropertyValue('--seek-pct')!==vp) vol.style.setProperty('--seek-pct', vp);
    }
    const vol2=$("volSet");
    if(vol2 && !vol2._dragging){
      if(Number(vol2.value)!==volPct) vol2.value = volPct;
      const vp2 = (clamp(volPct,0,1000)/10)+'%';
      if(vol2.style.getPropertyValue('--seek-pct')!==vp2) vol2.style.setProperty('--seek-pct', vp2);
    }
    const volVal=$("volSetVal");
    if(volVal) setTxt(volVal, volPct + "%");
    // НЕ вызываем applyVolume здесь — громкость уже применена плеером.
    // renderNowPlaying только ОТОБРАЖАЕТ состояние, не меняет его.

    const posMs = st.positionMs||0, durMs = st.durationMs||0;
    setTxt($('timeCur'), fmtMs(posMs));
    setTxt($('timeDur'), fmtMs(durMs));
    const seek = $('seek');
    // длительность кэшируем для пузыря перемотки: иначе seekApplyX звал
    // бы getState() на КАЖДОМ move (до 60 раз/с) — это сборка снапшота
    if(seek) seek._durMs = durMs;
    if(seek && !seek._dragging){
      const sv = durMs>0 ? Math.round((posMs/durMs)*1000) : 0;
      if(Number(seek.value)!==sv) seek.value = sv;
      // --seek-pct = градиент заливки: пишем только при заметном сдвиге
      // (4 раза в секунду пустая запись в стиль = лишний style recalc)
      const spct = (durMs>0 ? (posMs/durMs)*100 : 0).toFixed(1)+'%';
      if(seek.style.getPropertyValue('--seek-pct') !== spct) seek.style.setProperty('--seek-pct', spct);
      seek._lastRender = Date.now(); // 500мс-интервал не должен дублировать запись
    }

    $('btnWave').classList.toggle('active', !!st.wave);

    const q = st.currentQueue || [];
    const qm=$('queueMeta'); if(qm) setTxt(qm, q.length ? (q.length+' треков') : 'Пусто');
    renderHeart();

    // ---- мини-плеер ----
    const mini = $('miniBar');
    if(mini){
      mini.classList.toggle('on', !!t);
      if(t){
        const mt=$('miniTitle'); if(mt) mt.textContent = title;
        const ma=$('miniArtist'); if(ma) ma.textContent = artist;
        const mc=$('miniCover');
        if(mc){
          const cov2 = artSrc(t);
          if(cov2){
            if(mc.dataset.src !== cov2){ mc.innerHTML = '<img src="'+esc(cov2)+'" alt="">'; mc.dataset.src = cov2; }
          } else if(mc.dataset.src){ mc.innerHTML = '♪'; mc.dataset.src = ''; }
        }
        const mi=$('miniIcon'); if(mi) mi.textContent = playing ? '⏸' : '▶';
        const miniPlay=$('miniPlay'); if(miniPlay) miniPlay.classList.toggle('is-playing', !!playing);
      }
    }
  }

  /* ================= lyrics ================= */
  function renderLyrics(st){
    const l = st.lyrics || {};
    const track = st.currentTrack;
    const lines = l.syncedLines || [];
    const plain = l.plainLines || [];
    const posMs = st.positionMs||0;
    const box = $('lyricsLine');
    if(!box) return;

    // setTxt пишет в DOM ТОЛЬКО при реальном изменении: раньше status/next
    // переписывались 4 раза в секунду даже когда ничего не менялось.
    const clearKara = ()=>{ if(box._karaOn || box._firmyKara){ box._firmyKara=null; box._karaOn=false; box.textContent=''; } };

    if(!track){
      setTxt($('lyricsStatus'), '—');
      clearKara();
      setTxt(box, 'Включи трек — текст появится здесь');
      setTxt($('lyricsNext'), '');
      return;
    }
    const stEl = $('lyricsStatus');
    setTxt(stEl,
      l.transcribing ? 'слушаю…'
      : l.loading ? 'ищу…'
      : (l.found && lines.length) ? 'синхронно'
      : (l.found && plain.length) ? 'текст'
      : 'нет текста');
    // пока идёт поиск/прослушивание — статус мягко мигает (CSS .busy)
    if(stEl) stEl.classList.toggle('busy', !!(l.transcribing || l.loading));

    let idx = -1;
    if(lines.length && M.currentLyricIndex) idx = M.currentLyricIndex();

    if(lines.length && idx>=0){
      const line = lines[idx];
      const next = lines[idx+1];
      const start = Number(line.timeMs||0);
      const end = (next && Number(next.timeMs)>start) ? Number(next.timeMs) : start + 4000;
      const prog = clamp((posMs - start) / Math.max(500, end - start), 0, 1);
      if(window.FirmyKaraoke) window.FirmyKaraoke.render(box, line.text||'', prog);
      else setTxt(box, line.text||'');
      box._karaOn = true;
      setTxt($('lyricsNext'), next ? (next.text||'') : '');
    } else if(plain.length){
      clearKara();
      setTxt(box, plain.slice(0,2).join('\n'));
      setTxt($('lyricsNext'), plain[2] || '');
    } else {
      clearKara();
      setTxt(box, st.playbackStatus==='Playing' ? 'Текст не найден' : 'Нет текста для этого трека');
      setTxt($('lyricsNext'), '');
    }
  }

  let lastMsKey = '';
  function syncAll(){
    const st = M.getState();
    renderNowPlaying(st);
    renderLyrics(st);
    // mediaSession — только при смене трека (раньше на каждый emit,
    // 4 раза в секунду: создание MediaMetadata + перерегистрация хендлеров)
    try{
      const t = st.currentTrack;
      const key = t ? (String(t.id||'')+'|'+String(t.title||'')+'|'+String(t.artist||'')) : '';
      if(key !== lastMsKey){
        lastMsKey = key;
        // новый трек — свёрнутая карточка текста возвращается на место
        const lc = $('lyricsCard'); if(lc) lc.hidden = false;
        if(window.FirmyMobileBridge) window.FirmyMobileBridge.syncMediaSession(st);
      }
    }catch{ /* noop */ }
    // большой текст (7.0) обновляется вместе с обычным
    try{ renderBigLyrics(st); }catch{ /* noop */ }
  }

  /* ================= controls ================= */
  $('btnPlay').addEventListener('click', ()=>{ M.toggle(); });
  $('btnNext').addEventListener('click', ()=>{ M.next(); });
  $('btnPrev').addEventListener('click', ()=>{ M.previous(); });
  $('btnShuffle').addEventListener('click', ()=>{ M.setShuffle(!M.getState().shuffle); });
  $('btnRepeat').addEventListener('click', ()=>{
    const order=['off','all','one'];
    const cur = M.getState().repeat || 'off';
    M.setRepeat(order[(order.indexOf(cur)+1)%order.length]);
  });
  $('btnSpeed').addEventListener('click', ()=>{
    const steps=[0.75,1,1.25,1.5,2];
    const cur = M.getState().speed||1;
    const i = steps.indexOf(cur);
    M.setSpeed(steps[(i+1)%steps.length] || 1);
  });
  $('speedSelect').addEventListener('change', e=>M.setSpeed(Number(e.target.value)||1));

  function syncVolumeUI(pct){
    pct = clamp(Math.round(Number(pct)||0), 0, 1000);
    const vol=$('vol'); const vol2=$('volSet'); const volVal=$('volSetVal');
    const fill = (pct/10)+'%';
    if(vol){ vol.value = pct; vol.style.setProperty('--seek-pct', fill); }
    if(vol2){ vol2.value = pct; vol2.style.setProperty('--seek-pct', fill); }
    if(volVal) volVal.textContent = pct + '%';
    applyVolume(pct/100);
  }
  function applyVolume(val){ M.setVolume(clamp(Number(val)||0, 0, 10)); }
  function fillRange(el){
    if(!el) return;
    const max = Number(el.max)||100;
    el.style.setProperty('--seek-pct', (clamp(Number(el.value)||0,0,max)/max*100)+'%');
  }
  function wireVolume(id){
    const el=$(id); if(!el) return;
    const on = (e)=>{ const pct = clamp(Number(e.target.value)||0,0,1000); fillRange(e.target); syncVolumeUI(pct); };
    el.addEventListener('input', on);
    el.addEventListener('change', on);
    // Флаг перетаскивания — свой у каждого слайдера: пока тащишь его,
    // renderNowPlaying не трогает ЭТОТ слайдер, второй живёт своей жизнью.
    ['pointerdown','touchstart','mousedown'].forEach(ev=>el.addEventListener(ev, ()=>{ el._dragging=true; }, {passive:true}));
    ['pointerup','touchend','touchcancel','mouseup','mouseleave','blur'].forEach(ev=>el.addEventListener(ev, ()=>{ el._dragging=false; }, {passive:true}));
    // Клавиатурный ввод (стрелки/Home/End) не генерирует pointer-события:
    // сбрасываем флаг через короткий таймаут, иначе он навсегда останется
    // true и слайдер перестанет обновляться от состояния плеера.
    el.addEventListener('keydown', ()=>{ clearTimeout(el._volKeyT); el._volKeyT = setTimeout(()=>{ el._dragging=false; }, 300); });
  }
  wireVolume('vol');
  wireVolume('volSet');

  // ---- ПРОМОТКА ТРЕКА ----
  // В WKWebView нативный range ненадёжен: касание внутри прокручиваемого
  // экрана часто превращается в скролл (pointercancel), палец уходит с
  // элемента и pointerup не приходит — флаг _dragging залипает, и полоса
  // перестаёт двигаться воообще. Плюс прошлый баг: в seekPercent отдавали
  // ratio (0..1) вместо процентов (0..100) — перемотка прыгала в НАЧАЛО
  // трека. Теперь позицию считаем сами от координаты касания.
  const seek = $('seek');
  const seekBubble = $('seekBubble');
  function seekResetUI(){
    seek._dragging = false;
    seek.classList.remove('scrubbing');
    if(seekBubble) seekBubble.hidden = true;
  }
  function seekApplyX(x){
    const r = seek.getBoundingClientRect();
    const ratio = r.width > 0 ? clamp((x - r.left) / r.width, 0, 1) : 0;
    const v = Math.round(ratio * 1000);
    if(Number(seek.value) !== v) seek.value = v;
    seek.style.setProperty('--seek-pct', (ratio * 100).toFixed(1) + '%');
    if(seekBubble){
      seekBubble.hidden = false;
      const txt = fmtMs(ratio * (seek._durMs || 0));
      if(seekBubble.textContent !== txt) seekBubble.textContent = txt; // текст не переписываем без нужды
      seekBubble.style.left = (ratio * 100).toFixed(2) + '%';
      seek.classList.add('scrubbing');
    }
    return ratio;
  }
  function seekCommit(ratio){
    if(!seek._dragging && ratio == null) return;
    seek._touched = false; // жест уже закоммичен — второй путь (touchend) не должен повторять
    seekResetUI();
    const r = (ratio != null) ? ratio : clamp(Number(seek.value) / 1000, 0, 1);
    M.seekRatio(r); // seekRatio ждёт 0..1 — НЕ seekPercent (там 0..100)
  }
  seek._dragging = false;
  seek.addEventListener('pointerdown', e=>{
    seek._dragging = true;
    try{ seek.setPointerCapture(e.pointerId); }catch{}
    seekApplyX(e.clientX);
    e.preventDefault(); // свой скраб целиком: нативный range не мешает
  });
  seek.addEventListener('pointermove', e=>{ if(seek._dragging) seekApplyX(e.clientX); });
  seek.addEventListener('pointerup', e=>{ if(seek._dragging) seekCommit(seekApplyX(e.clientX)); });
  seek.addEventListener('pointercancel', seekResetUI);
  // touch-путь: iOS шлёт и pointer, и touch. preventDefault на touchstart
  // гасит НАТИВНОЕ поведение range'а (его default-action перетирает наше
  // значение), а touch-action:none в CSS гасит превращение жеста в скролл.
  // _touched живёт отдельно от _dragging: чужой pointercancel не должен
  // убивать перетаскивание — touchmove просто поднимает флаг обратно.
  seek.addEventListener('touchstart', e=>{
    e.preventDefault();
    seek._touched = true;
    seek._dragging = true;
    const t = e.touches[0]; if(t) seekApplyX(t.clientX);
  }, {passive:false});
  seek.addEventListener('touchmove', e=>{
    if(!seek._touched) return;
    seek._dragging = true;
    e.preventDefault();
    const t = e.touches[0]; if(t) seekApplyX(t.clientX);
  }, {passive:false});
  seek.addEventListener('touchend', ()=>{
    if(!seek._touched) return;
    seek._touched = false;
    // коммит по значению: флаг мог сбросить pointercancel
    seekCommit(clamp(Number(seek.value)/1000, 0, 1));
  });
  seek.addEventListener('touchcancel', ()=>{ seek._touched = false; seekResetUI(); });
  // Страховки от залипшего флага: up может уйти на window, а приложение
  // могут свернуть прямо во время касания — pointerup не придёт вовсе.
  window.addEventListener('pointerup', ()=>{ if(seek._dragging) seekCommit(); }, {passive:true});
  window.addEventListener('touchend', ()=>{
    if(!seek._touched && !seek._dragging) return;
    seek._touched = false;
    seekCommit(clamp(Number(seek.value)/1000, 0, 1));
  }, {passive:true});
  // Сворачивание приложения во время касания: события не приходят вовсе —
  // иначе флаг остаётся true и полоса замирает до перезапуска плеера.
  document.addEventListener('visibilitychange', ()=>{
    if(document.visibilityState !== 'visible' && (seek._dragging || seek._touched)){
      seek._touched = false;
      seekResetUI();
    }
  });
  // Клавиатура/VoiceOver: input/change без pointer-событий.
  // При активном скрабе (флаг уже true) нативный input игнорируем —
  // иначе он без таймаута «заморозил» бы перетаскивание на середине.
  seek.addEventListener('input', ()=>{
    if(seek._dragging) return;
    seek._dragging = true;
    fillRange(seek);
    if(seekBubble){
      seekBubble.hidden = false;
      const txt = fmtMs((Number(seek.value) / 1000) * (seek._durMs || 0));
      if(seekBubble.textContent !== txt) seekBubble.textContent = txt;
      seekBubble.style.left = (Number(seek.value) / 10) + '%';
      seek.classList.add('scrubbing');
    }
    clearTimeout(seek._inputT);
    // тишина после input = отпустили; если в это время уже идёт touch-скраб —
    // не коммитим на середине жеста (его закоммитит touchend)
    seek._inputT = setTimeout(()=>{ if(!seek._touched) seekCommit(); }, 700);
  });
  seek.addEventListener('change', ()=>{ fillRange(seek); seekCommit(); });

  $('btnWave').addEventListener('click', async ()=>{
    try{
      if(M.getState().wave) M.stopWave();
      else await M.startWave();
      syncAll();
    }catch(e){ toast(e.message||String(e)); }
  });

  $('btnLike').addEventListener('click', toggleFav);
  $('btnSleep').addEventListener('click', cycleSleep);
  $('btnSleepCancel').addEventListener('click', ()=>clearSleep());

  // ---- мини-плеер: кнопки ----
  const mo1=$('miniOpen'); if(mo1) mo1.addEventListener('click', openPlayer);
  const mo2=$('miniOpen2'); if(mo2) mo2.addEventListener('click', openPlayer);
  const mp=$('miniPlay'); if(mp) mp.addEventListener('click', ()=>M.toggle());
  const mn=$('miniNext'); if(mn) mn.addEventListener('click', ()=>M.next());

  /* ================= search ================= */
  async function doSearch(){
    const q = $('searchInput').value.trim();
    if(!q){ toast('Введи запрос'); return false; }
    lastListKind = 'search';
    $('searchList').innerHTML = '<div class="empty loading">Ищу…</div>';
    try{
      const res = await F.remoteMusicSearch(q, 'vk', 50, 0);
      searchResults = res.items || [];
      pushSearchHistory(q);
      renderSearchResults(searchResults);
      blessToast();
      return true;
    }catch(e){
      listNote = esc(String((e && e.message) || e));
      fmErr('search', listNote);
      searchResults = [];
      renderSearchResults([]);
      return false;
    }
  }
  $('btnSearch').addEventListener('click', doSearch);
  $('searchInput').addEventListener('keydown', e=>{ if(e.key==='Enter') doSearch(); });

  async function loadList(kind, fn, label){
    lastListKind = kind;
    $('searchList').innerHTML = '<div class="empty loading">'+label+'</div>';
    try{
      const res = await fn();
      if(res && res.ok === false && res.error && !(res.items && res.items.length)){
        throw new Error(res.error);
      }
      searchResults = (res && res.items) || res || [];
      renderSearchResults(searchResults);
      blessToast();
      return true;
    }catch(e){
      listNote = esc(String((e && e.message) || e));
      fmErr('loadList:'+kind, listNote);
      searchResults = [];
      renderSearchResults([]);
      return false;
    }
  }
  $('btnMyTracks').addEventListener('click', ()=>loadList('my', ()=>F.remoteMusicMyTracks(200,0), 'Загружаю мои треки…'));
  $('btnRecs').addEventListener('click', ()=>loadList('rec', ()=>F.remoteMusicRecommendations(60), 'Загружаю рекомендации…'));
  $('btnFav').addEventListener('click', ()=>{
    lastListKind = 'fav';
    searchResults = favs.slice();
    renderSearchResults(searchResults);
    if(!favs.length) toast('В избранном пока пусто');
  });
  $('btnHistory').addEventListener('click', ()=>{
    lastListKind = 'history';
    const h = (M.getListeningHistory && M.getListeningHistory()) || [];
    searchResults = h.map(x=>x.track).filter(Boolean);
    renderSearchResults(searchResults);
    if(!searchResults.length) toast('История пуста — послушай музыку');
  });
  $('btnRefresh').addEventListener('click', async ()=>{
    let ok = false;
    try{
      if(lastListKind==='search') ok = await doSearch();
      else if(lastListKind==='rec') ok = await loadList('rec', ()=>F.remoteMusicRecommendations(60), 'Обновляю рекомендации…');
      else if(lastListKind==='fav'){ searchResults=favs.slice(); renderSearchResults(searchResults); ok = true; }
      else if(lastListKind==='history'){ const h=(M.getListeningHistory&&M.getListeningHistory())||[]; searchResults=h.map(x=>x.track).filter(Boolean); renderSearchResults(searchResults); ok = true; }
      else ok = await loadList('my', ()=>F.remoteMusicMyTracks(200,0), 'Обновляю мои треки…');
    }catch(e){ ok = false; }
    toast(ok ? 'Обновлено' : 'Не удалось обновить');
  });

  function renderSearchResults(items){
    const host = $('searchList');
    if(!host) return;
    // панель результата (7.0): сколько нашлось + «играть всё» / «перемешать»
    const rb = $('resBar');
    if(rb){
      const n = (items && items.length) || 0;
      rb.hidden = !n;
      setTxt($('resCount'), n + ' треков');
    }
    if(!items || !items.length){
      host.innerHTML = listNote
        ? '<div class="empty err">⚠ Треки не загрузились<br>' + listNote + '</div>'
        : '<div class="empty">Ничего не найдено</div>';
      return;
    }
    listNote = '';
    const curId = (M.getState().currentTrack||{}).id;
    host.innerHTML = items.map((t,i)=>{
      const cover = t.cover ? '<img src="'+esc(t.cover)+'" alt="">' : '♪';
      const playing = t.id!=null && String(t.id)===String(curId);
      return '<div class="row'+(playing?' playing':'')+'" data-si="'+i+'" style="--i:'+Math.min(i,8)+'">'+
        '<div class="r-num">'+(i+1)+'</div>'+
        '<div class="r-cover">'+cover+'</div>'+
        '<div class="r-meta"><div class="r-title">'+esc(t.title||'Без названия')+'</div>'+
        '<div class="r-sub">'+esc(t.artist||'')+'</div></div>'+
        '<div class="r-dur">'+fmtSec(t.duration)+'</div>'+
        '<button class="r-btn" data-add="'+i+'" title="В очередь">＋</button>'+
      '</div>';
    }).join('');
    host.querySelectorAll('[data-si]').forEach(el=>{
      el.addEventListener('click', async (e)=>{
        if(e.target && e.target.closest('[data-add]')) return;
        const i = Number(el.getAttribute('data-si'));
        const track = items[i];
        if(!track) return;
        await M.playTrack(track, items);
        showTab('player');
      });
    });
    host.querySelectorAll('[data-add]').forEach(btn=>{
      btn.addEventListener('click', async (e)=>{
        e.stopPropagation();
        const i = Number(btn.getAttribute('data-add'));
        const track = items[i]; if(!track) return;
        try{ await M.addTracksToCurrent([track]); toast('Добавлено в очередь'); }
        catch(err){ toast(err.message||String(err)); }
      });
    });
  }

  /* ================= playlists / queue ================= */
  /* Вид Медиа (6.22): по умолчанию — ТОЛЬКО сетка плейлистов с количеством
     треков. Список песен открывается ТОЛЬКО после тапа на плейлист
     (просит пользователь: «ниже всё показывают» — больше не показываем).
     Очередь — отдельный переключатель, а не постоянный список внизу. */
  function mediaView(which){
    const browse=$('plBrowse'), detail=$('plDetail'), qb=$('queueBlock');
    if(browse) browse.hidden = which!=='pl';
    if(detail) detail.hidden = which!=='detail';
    if(qb) qb.hidden = which!=='q';
    document.querySelectorAll('.seg-btn').forEach(b=>
      b.classList.toggle('active', b.dataset.media === (which==='detail' ? 'pl' : which)));
  }
  /* Общий рендер строк внутри открытого плейлиста (локального или VK):
     песни видны ТОЛЬКО здесь — в очередь снизу не вываливаются. */
  function fillDetailRows(tracks, pick, boxSel){
    const box = boxSel ? ((typeof boxSel === 'string') ? $(boxSel) : boxSel) : $('plTracks');
    if(!box) return;
    box._tracks = tracks || [];
    fillDetailRows._tracks = tracks || [];
    const curId = String((M.getState().currentTrack||{}).id ?? '');
    box.innerHTML = tracks.map((t,i)=>{
      const cover = t.cover ? '<img src="'+esc(t.cover)+'" alt="">' : '♪';
      const playing = t.id!=null && String(t.id)===curId;
      return '<div class="row'+(playing?' playing':'')+'" data-pli="'+i+'" style="--i:'+Math.min(i,8)+'">'+
        '<div class="r-num">'+(i+1)+'</div>'+
        '<div class="r-cover">'+cover+'</div>'+
        '<div class="r-meta"><div class="r-title">'+esc(t.title||'Без названия')+'</div>'+
        '<div class="r-sub">'+esc(t.artist||'')+'</div></div>'+
        '<div class="r-dur">'+fmtSec(t.duration)+'</div>'+
      '</div>';
    }).join('') || '<div class="empty">В плейлисте пока нет треков — добавь файлом</div>';
    box.querySelectorAll('[data-pli]').forEach(el=>{
      el.addEventListener('click', async ()=>{
        const i=Number(el.getAttribute('data-pli'));
        try{ await pick(i, tracks); showTab('player'); }
        catch(err){ toast((err&&err.message)||String(err)); }
      });
    });
  }
  async function openPlaylistDetail(id){
    try{
      const pls = renderPlaylists._pls || await M.listPlaylists();
      const p = (pls||[]).find(x=>String(x.id)===String(id));
      if(!p){ toast('Плейлист не найден'); return; }
      const tracks = p.tracks||[];
      setTxt($('plDetailName'), p.name||'Плейлист');
      setTxt($('plDetailMeta'), tracks.length + ' треков');
      fillDetailRows(tracks, async (i)=>{
        await M.setPlaylist(id); // очередь = треки этого плейлиста
        await M.playAt(i);
      });
      mediaView('detail');
    }catch(e){ console.warn(e); }
  }
  /* VK-плейлист: треки грузим ТОЛЬКО по тапу и показываем только внутри него,
     счётчик — из API VK. Очередь при воспроизведении = ровно эти треки,
     ничего общего не подмешивается (просит пользователь). */
  async function openVkPlaylistDetail(ownerId, albumId, title, count){
    try{
      const key = String(ownerId)+'_'+String(albumId);
      setTxt($('plDetailName'), title||'VK плейлист');
      setTxt($('plDetailMeta'), (count||0) + ' треков');
      const box=$('plTracks');
      if(box){ box.innerHTML='<div class="empty loading">Загружаю треки VK…</div>'; box._tracks = []; }
      mediaView('detail');
      let tracks = (renderPlaylists._vkTracks||{})[key];
      if(!tracks){
        const res = await F.remoteMusicPlaylistAll(ownerId, albumId);
        tracks = (res&&res.items)||[];
        renderPlaylists._vkTracks = renderPlaylists._vkTracks||{};
        renderPlaylists._vkTracks[key] = tracks;
      }
      setTxt($('plDetailMeta'), ((count||0) || tracks.length) + ' треков');
      fillDetailRows(tracks, async (i, list)=>{
        await M.playTrack(list[i], list); // очередь = ТОЛЬКО треки этого плейлиста
      });
    }catch(e){
      const box=$('plTracks');
      if(box) box.innerHTML='<div class="empty err">⚠ Не удалось загрузить плейлист VK<br>'+esc(String((e&&e.message)||e))+'</div>';
      console.warn(e);
    }
  }
  async function renderPlaylists(){
    try{
      const pls = await M.listPlaylists();
      renderPlaylists._pls = pls;
      let total=0; for(const p of pls) total += ((p&&p.tracks)||[]).length;
      /* VK-плейлисты (6.30): карточки со СЧЁТЧИКОМ песен, а сами треки
         грузятся и показываются ТОЛЬКО после тапа на плейлист — в общую
         очередь снизу они не вываливаются. */
      let vk=[]; let vkOn=false; let vkErr=false;
      try{ vkOn = !!(await F.getVKStatus()).connected; }catch{}
      if(vkOn){
        if(renderPlaylists._vk && renderPlaylists._vkAt && (Date.now()-renderPlaylists._vkAt) < 45000){
          vk = renderPlaylists._vk;
        }else{
          try{
            const r = await F.remoteMusicPlaylists();
            vk = ((r&&r.items)||[]).map(p=>({
              ownerId:String(p.ownerId), id:String(p.id),
              title:p.title||'Плейлист', count:Number(p.count)||0
            }));
            renderPlaylists._vk = vk;
            renderPlaylists._vkAt = Date.now();
          }catch(e){ vkErr=true; console.warn('vkPlaylists', e); }
        }
      }
      setTxt($('plCount'), pls.length + ' плейлист(ов) · ' + total + ' треков' +
        (vk.length ? ' · VK: ' + vk.length + ' плейлист(ов)' : (vkErr ? ' · VK: не загрузились' : '')));
      const localHtml = pls.map(p=>
        '<div class="pl-card" data-pl="'+esc(p.id)+'">'+
          '<div class="pl-ico">≡</div>'+
          '<div class="pl-t">'+esc(p.name)+'</div>'+
          '<div class="pl-s"><b>'+((p.tracks||[]).length)+'</b> треков</div>'+
          '<button class="pl-x" data-pldel="'+esc(p.id)+'" title="Удалить">✕</button>'+
        '</div>'
      ).join('');
      const vkHtml = vk.map(p=>
        '<div class="pl-card vk" data-vkow="'+esc(p.ownerId)+'" data-vkid="'+esc(p.id)+'" '+
          'data-vktitle="'+esc(p.title)+'" data-vkcount="'+p.count+'">'+
          '<div class="pl-ico">VK</div>'+
          '<div class="pl-t">'+esc(p.title)+'</div>'+
          '<div class="pl-s"><b>'+p.count+'</b> треков</div>'+
        '</div>'
      ).join('');
      $('plList').innerHTML = (localHtml + vkHtml) || '<div class="empty">Нет плейлистов — создай первый</div>';
      $('plList').querySelectorAll('[data-vkow]').forEach(el=>{
        el.addEventListener('click', ()=>{
          openVkPlaylistDetail(
            el.getAttribute('data-vkow'), el.getAttribute('data-vkid'),
            el.getAttribute('data-vktitle'), Number(el.getAttribute('data-vkcount'))||0);
        });
      });
      $('plList').querySelectorAll('[data-pl]').forEach(el=>{
        el.addEventListener('click', (e)=>{
          if(e.target && e.target.closest('[data-pldel]')) return;
          openPlaylistDetail(el.getAttribute('data-pl'));
        });
      });
      $('plList').querySelectorAll('[data-pldel]').forEach(btn=>{
        btn.addEventListener('click', async (e)=>{
          e.stopPropagation();
          const id = btn.getAttribute('data-pldel');
          const p = (pls||[]).find(x=>String(x.id)===String(id));
          const okc = await uiConfirm({ title:'Удалить плейлист?', text:(p&&p.name)||'', ok:'Удалить' });
          if(!okc) return;
          await M.deletePlaylist(id);
          renderPlaylists(); renderQueue(true);
          toast('Плейлист удалён');
        });
      });
    }catch(e){ console.warn(e); }
    renderQueue();
  }

  async function renderQueue(force){
    const st = M.getState();
    const q = st.currentQueue || [];
    const curId = (st.currentTrack||{}).id;
    const qt=$('queueTitle'); if(qt) setTxt(qt, 'ОЧЕРЕДЬ');
    // сигнатура очереди: без изменений НЕ перерисовываем (раньше onState
    // строил innerHTML на 200 строк 4 раза в секунду — грел телефон)
    const sig = q.length+'|'+(curId??'')+'|'+(q.length ? (q[0]?.id??'')+'#'+(q[q.length-1]?.id??'') : '');
    if(!force && sig===renderQueue._sig) return;
    renderQueue._sig = sig;
    if(!q.length){ $('queueList').innerHTML = '<div class="empty">Очередь пуста. Добавь треки из поиска или файлом.</div>'; return; }
    $('queueList').innerHTML = q.slice(0,200).map((t,i)=>{
      const cover = t.cover ? '<img src="'+esc(t.cover)+'" alt="">' : '♪';
      const playing = t.id!=null && String(t.id)===String(curId);
      return '<div class="row'+(playing?' playing':'')+'" data-qi="'+i+'" style="--i:'+Math.min(i,8)+'">'+
        '<div class="r-num">'+(i+1)+'</div>'+
        '<div class="r-cover">'+cover+'</div>'+
        '<div class="r-meta"><div class="r-title">'+esc(t.title||'Без названия')+'</div>'+
        '<div class="r-sub">'+esc(t.artist||'')+'</div></div>'+
        '<div class="r-dur">'+fmtSec(t.duration)+'</div>'+
        '<button class="r-btn" data-qdel="'+i+'" title="Убрать">✕</button>'+
      '</div>';
    }).join('');
    $('queueList').querySelectorAll('[data-qi]').forEach(el=>{
      el.addEventListener('click', async (e)=>{
        if(e.target && e.target.closest('[data-qdel]')) return;
        await M.playAt(Number(el.getAttribute('data-qi')));
        showTab('player');
      });
    });
    $('queueList').querySelectorAll('[data-qdel]').forEach(btn=>{
      btn.addEventListener('click', async (e)=>{
        e.stopPropagation();
        const i = Number(btn.getAttribute('data-qdel'));
        const q2 = (M.getState().currentQueue)||[];
        const t = q2[i];
        if(t) await M.removeTrack(t.id);
        renderQueue(true);
      });
    });
  }

  /* переключатель вида Медиа: плейлисты ↔ очередь, кнопка «назад» из
     открытого плейлиста (элементы статичны в HTML — вешаем один раз) */
  document.querySelectorAll('[data-media]').forEach(b=>{
    b.addEventListener('click', ()=>mediaView(b.getAttribute('data-media')));
  });
  const plBackBtn=$('plBack');
  if(plBackBtn) plBackBtn.addEventListener('click', ()=>mediaView('pl'));

  $('btnNewPl').addEventListener('click', async ()=>{
    const name = await uiPrompt({ title:'Новый плейлист', placeholder:'Название', value:'Новый плейлист', ok:'Создать' });
    if(!name) return;
    await M.createPlaylist(name);
    renderPlaylists();
  });
  $('btnAddFile').addEventListener('click', async ()=>{
    try{
      await M.addFiles(); renderQueue(true); toast('Файлы добавлены');
      // добавили файл — сразу показываем, куда он лег (если не открыт плейлист)
      const det=$('plDetail'); if(!det || det.hidden) mediaView('q');
    }
    catch(e){ toast(e.message||String(e)); }
  });
  $('btnAddUrl').addEventListener('click', async ()=>{
    const url = $('urlInput').value.trim(); if(!url) return;
    try{ await M.addUrl(url); $('urlInput').value=''; renderQueue(true); toast('Добавлено'); }
    catch(e){ toast(e.message||String(e)); }
  });

  /* ================= СЛУЧАЙНЫЙ ТРЕК ================= */
  $('btnRandom').addEventListener('click', async ()=>{
    let pool = (M.getState().currentQueue || []).slice();
    if(!pool.length) pool = searchResults.slice();
    if(!pool.length){ toast('Нет треков — загрузи музыку'); return; }
    const t = pool[Math.floor(Math.random()*pool.length)];
    await M.playTrack(t, pool);
    showTab('player');
    toast('Случайный трек: '+(t.title||''));
  });

  /* ================= EQ ================= */
  const EQ_UI_BANDS = [
    {label:'60', hz:60},{label:'150', hz:150},{label:'400', hz:400},
    {label:'1k', hz:1000},{label:'2.4k', hz:2400},{label:'15k', hz:15000},
  ];
  const EQ_UI_PRESETS = {
    'flat':{name:'Свой', gains:[0,0,0,0,0,0]},
    'bass':{name:'Больше баса', gains:[7,5,2,0,0,0]},
    'rock':{name:'Рок', gains:[5,3,0,1,3,4]},
    'pop':{name:'Поп', gains:[-1,2,4,4,2,0]},
    'electro':{name:'Электроника', gains:[6,4,0,1,4,5]},
    'hiphop':{name:'Хип-хоп', gains:[7,5,1,-1,2,3]},
    'jazz':{name:'Джаз', gains:[4,2,0,1,2,3]},
    'classic':{name:'Классика', gains:[3,2,0,0,2,3]},
    'voice':{name:'Вокал', gains:[-2,0,3,5,3,0]},
    'party':{name:'Вечеринка', gains:[6,4,2,2,4,5]},
  };
  function eqBands(){
    const st = M.getState(); const eq = st.eq || M.getEQ?.() || {};
    let src = ((eq.bands)||[]).map(b=>({...b}));
    if(!src.length) src = (M.EQ_FREQUENCIES||[]).map((f,i)=>({frequency:f,gain:0,q:1.41,type:'peaking',enabled:true,id:i}));
    return src;
  }
  function nearestBandIndex(src, hz){
    let bi=0, bd=Infinity;
    for(let j=0;j<EQ_UI_BANDS.length;j++){
      const d = Math.abs(Math.log((Number(src.frequency)||1)) - Math.log(EQ_UI_BANDS[j].hz));
      if(d<bd){ bd=d; bi=j; }
    }
    return bi;
  }
  function eqUiGainsFromState(eq){
    const bands = (eq&&eq.bands)||[];
    if(!bands.length) return [0,0,0,0,0,0];
    return EQ_UI_BANDS.map(target=>{
      let best=null, bd=Infinity;
      for(const b of bands){
        const f = Number(b.frequency||b.freq||1);
        const d = Math.abs(Math.log(f)-Math.log(target.hz));
        if(d<bd){ bd=d; best=b; }
      }
      return Number(best&&best.gain||0);
    });
  }
  function applyEqUiPreset(key){
    const p = EQ_UI_PRESETS[key] || EQ_UI_PRESETS.flat;
    const src = eqBands();
    for(let i=0;i<src.length;i++){
      const bi = nearestBandIndex(src[i], 0);
      src[i] = {...src[i], gain:Number(p.gains[bi]||0), enabled:true};
    }
    M.setEQ({enabled:true, preset:key, bands:src});
  }
  function setEqUiBand(index, gain){
    const src = eqBands();
    for(let i=0;i<src.length;i++){
      if(nearestBandIndex(src[i],0)===index) src[i] = {...src[i], gain:Number(gain), enabled:true};
    }
    M.setEQ({enabled:true, preset:'custom', bands:src});
  }
  function renderEq(){
    const st = M.getState(); const eq = (st&&st.eq)||{};
    const gains = eqUiGainsFromState(eq);
    $('eqToggle').classList.toggle('on', !!eq.enabled);
    $('eqToggle').textContent = eq.enabled ? 'ВКЛ' : 'ВЫКЛ';
    $('eqPresets').innerHTML = Object.keys(EQ_UI_PRESETS).map(k=>
      '<button class="eq-preset'+((eq.preset||'flat')===k?' active':'')+'" data-eqp="'+k+'">'+EQ_UI_PRESETS[k].name+'</button>'
    ).join('');
    $('eqGraph').innerHTML = EQ_UI_BANDS.map((b,i)=>{
      const g = Number(gains[i]||0);
      const h = Math.max(4, Math.round(((g+18)/36)*100));
      return '<div class="eq-col">'+
        '<div class="eq-val">'+(g>0?'+':'')+g.toFixed(0)+'</div>'+
        '<div class="eq-bar-wrap"><div class="eq-zero"></div><div class="eq-bar" style="height:'+h+'%"></div></div>'+
        '<input class="eq-slider" data-eqb="'+i+'" type="range" min="-18" max="18" step="1" value="'+g+'">'+
        '<div class="eq-freq">'+b.label+'</div>'+
      '</div>';
    }).join('');
    $('eqPresetName').textContent = (EQ_UI_PRESETS[eq.preset] && EQ_UI_PRESETS[eq.preset].name) || 'Свой';

    $('eqPresets').querySelectorAll('[data-eqp]').forEach(btn=>btn.addEventListener('click', ()=>{
      applyEqUiPreset(btn.getAttribute('data-eqp')); renderEq();
    }));
    $('eqGraph').querySelectorAll('[data-eqb]').forEach(inp=>inp.addEventListener('input', ()=>{
      const idx = Number(inp.getAttribute('data-eqb'));
      const val = Number(inp.value);
      setEqUiBand(idx, val);
      const col = inp.closest('.eq-col');
      if(col){
        col.querySelector('.eq-val').textContent = (val>0?'+':'')+val.toFixed(0);
        col.querySelector('.eq-bar').style.height = Math.max(4, Math.round(((val+18)/36)*100))+'%';
      }
      $('eqPresetName').textContent = 'Свой';
      $('eqPresets').querySelectorAll('[data-eqp]').forEach(b=>b.classList.remove('active'));
    }));
  }
  function openEq(){ $('eqBackdrop').hidden = false; renderEq(); }
  function closeEq(){ $('eqBackdrop').hidden = true; }
  $('btnEq').addEventListener('click', openEq);
  $('eqClose').addEventListener('click', closeEq);
  $('eqBackdrop').addEventListener('click', e=>{ if(e.target===$('eqBackdrop')) closeEq(); });
  $('eqToggle').addEventListener('click', ()=>{ const on = !M.getEQ().enabled; M.setEQ({enabled:on}); renderEq(); });
  $('eqReset').addEventListener('click', ()=>{ applyEqUiPreset('flat'); renderEq(); });

  /* ================= themes (Pulse / Sunset / Ice) ================= */
  const THEME_KEY = 'fm4-theme';
  const THEME_MIGRATE = { aurora:'pulse', ember:'sunset', mint:'ice' };
  const THEMES = ['pulse','sunset','ice'];
  function applyTheme(name){
    let n = THEMES.includes(name) ? name : 'pulse';
    document.documentElement.setAttribute('data-theme', n);
    document.querySelectorAll('.theme-dot').forEach(b=>b.classList.toggle('active', b.dataset.theme===n));
    try{ localStorage.setItem(THEME_KEY, n); }catch{}
  }
  document.querySelectorAll('.theme-dot').forEach(b=>b.addEventListener('click', ()=>applyTheme(b.dataset.theme)));

  /* ============================================================
     ГЛАВНАЯ 4.7: только плеер + текст песни + тихие действия
     (мои треки / моя волна / избранное) со списком под ними.
     Никаких плиток, статистики и мешанины.
     ============================================================ */
  let homeAct = null;        // 'my' | 'fav' — открытое под действиями; null — свёрнуто
  let homeMyCache = null;    // кэш «моих треков», чтобы не дёргать VK на каждый показ
  let homeLoading = false;

  function rowHTML(t, i, curId){
    const cover = t.cover ? '<img src="'+esc(t.cover)+'" alt="">' : '♪';
    const playing = t.id!=null && String(t.id)===String(curId);
    return '<div class="row'+(playing?' playing':'')+'" data-hi="'+i+'" style="--i:'+Math.min(i,8)+'">'+
      '<div class="r-num">'+(i+1)+'</div>'+
      '<div class="r-cover">'+cover+'</div>'+
      '<div class="r-meta"><div class="r-title">'+esc(t.title||'Без названия')+'</div>'+
      '<div class="r-sub">'+esc(t.artist||'')+'</div></div>'+
      '<div class="r-dur">'+fmtSec(t.duration)+'</div>'+
      '<button class="r-btn" data-hadd="'+i+'" title="В очередь">＋</button>'+
    '</div>';
  }
  function bindRows(host, items){
    host.querySelectorAll('[data-hi]').forEach(el=>{
      el.addEventListener('click', async (e)=>{
        if(e.target && e.target.closest('[data-hadd]')) return;
        const i = Number(el.getAttribute('data-hi'));
        const track = items[i]; if(!track) return;
        try{ await M.playTrack(track, items); showTab('home'); }
        catch(err){ toast((err && err.message) || String(err)); }
      });
    });
    host.querySelectorAll('[data-hadd]').forEach(btn=>{
      btn.addEventListener('click', async (e)=>{
        e.stopPropagation();
        const i = Number(btn.getAttribute('data-hadd'));
        const track = items[i]; if(!track) return;
        try{ await M.addTracksToCurrent([track]); toast('Добавлено в очередь'); }
        catch(err){ toast((err && err.message) || String(err)); }
      });
    });
  }
  function renderHome(){
    // подсветка активного тихого действия (NodeList кэшируем: раньше
    // querySelectorAll выполнялся на каждый тик таймера главной)
    if(!renderHome._acts) renderHome._acts = Array.from(document.querySelectorAll('.act'));
    renderHome._acts.forEach(b=>{
      b.classList.toggle('on', !!homeAct && b.getAttribute('data-hact')===homeAct);
    });
    const box = $('homeList');
    if(!box) return;
    // «моя волна» — действие, а не список: запускает поток и ничего не рисует
    if(!homeAct || homeAct==='wave'){ box.hidden = true; box.innerHTML = ''; renderHome._sig=''; return; }
    box.hidden = false;
    const curId = (M.getState().currentTrack||{}).id;

    if(homeAct==='fav'){
      const items = favs.slice();
      // без изменений — не перестраиваем список (экономия CPU и анимаций)
      const sig = 'fav|'+(curId??'')+'|'+items.length;
      if(sig===renderHome._sig && box.children.length) return;
      renderHome._sig = sig;
      box.innerHTML = items.length
        ? items.map((t,i)=>rowHTML(t,i,curId)).join('')
        : '<div class="empty">В избранном пока пусто — жми ♡ на плеере</div>';
      bindRows(box, items);
      return;
    }

    // мои треки (кэшируем, чтобы не дёргать VK на каждый показ Главной)
    if(homeMyCache && homeMyCache.length){
      const sig = 'my|'+(curId??'')+'|'+homeMyCache.length;
      if(sig===renderHome._sig && box.children.length) return;
      renderHome._sig = sig;
      box.innerHTML = homeMyCache.map((t,i)=>rowHTML(t,i,curId)).join('');
      bindRows(box, homeMyCache);
      return;
    }
    if(homeLoading) return;
    homeLoading = true;
    box.innerHTML = '<div class="empty loading">Загружаю мои треки из VK…</div>';
    F.remoteMusicMyTracks(200,0).then(r=>{
      homeMyCache = ((r && r.items) || r || []).filter(Boolean);
      homeLoading = false;
      renderHome._sig = '';
      if(homeAct==='my') renderHome();
    }).catch(e=>{
      homeLoading = false;
      renderHome._sig = '';
      const m = esc(String((e && e.message) || e));
      if(homeAct==='my') box.innerHTML = '<div class="empty err">⚠ Мои треки не загрузились<br>'+m+'</div>';
    });
  }

  // тихие действия под плеером: мои треки / моя волна / избранное
  document.querySelectorAll('.act').forEach(b=>b.addEventListener('click', async ()=>{
    const a = b.getAttribute('data-hact');
    if(a==='wave'){
      try{
        if(!M.getState().wave){ await M.startWave(); toast('Моя волна запущена ≈'); }
        homeAct = null;
        renderHome();
      }catch(e){ toast((e && e.message) || String(e)); }
      return;
    }
    homeAct = (homeAct===a) ? null : a; // повторное нажатие — свернуть список
    renderHome();
  }));

  /* ---------- история поисковых запросов (чипы под строкой поиска) ---------- */
  const QH_KEY = 'fm-search-history';
  function searchHistory(){
    try{ return JSON.parse(localStorage.getItem(QH_KEY) || '[]') || []; }
    catch{ return []; }
  }
  function pushSearchHistory(q){
    try{
      const h = searchHistory().filter(x=>x!==q);
      h.unshift(q);
      localStorage.setItem(QH_KEY, JSON.stringify(h.slice(0,8)));
    }catch{}
    renderFindHint();
  }
  function renderFindHint(){
    const box = $('findHint');
    if(!box) return;
    const h = searchHistory();
    if(!h.length){ box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = h.map(q=>'<button class="q-chip" data-q="'+esc(q)+'"><b>↻</b>'+esc(q)+'</button>').join('');
    box.querySelectorAll('[data-q]').forEach(b=>b.addEventListener('click', ()=>{
      $('searchInput').value = b.getAttribute('data-q');
      doSearch();
    }));
  }


  /* ================= 7.0: НОВЫЕ БЫСТРЫЕ ДЕЙСТВИЯ ================= */

  /* ---- Главная: плитки-действия ---- */
  const bq = $('btnQuickRandom');
  if(bq) bq.addEventListener('click', async ()=>{
    try{
      const all = (M.allTracks && M.allTracks()) || [];
      if(!all.length){ toast('Нет треков — добавь музыку или войди в VK'); return; }
      const pick = all[Math.floor(Math.random()*all.length)];
      await M.playTrack(pick, all);
      toast('Случайный трек ◈');
    }catch(e){ toast((e && e.message) || String(e)); }
  });
  const bw = $('btnQuickWave');
  if(bw) bw.addEventListener('click', async ()=>{
    try{
      if(M.getState().wave){ toast('Волна уже играет ≈'); return; }
      await M.startWave();
      toast('Моя волна запущена ≈');
    }catch(e){ toast((e && e.message) || String(e)); }
  });
  const be = $('btnQuickEq');
  if(be) be.addEventListener('click', ()=>{ try{ openEq(); }catch(e){ fmErr('openEq', (e && e.message) || e); } });

  /* ---- Большой текст песни: полноэкранный оверлей ---- */
  const blEl = $('bigLyrics');
  function bigLyricsOpen(){ return !!(blEl && !blEl.hidden); }
  function renderBigLyrics(st){
    if(!bigLyricsOpen()) return;
    const t = st.currentTrack;
    setTxt($('blTitle'), t ? (st.title || t.title || '—') : 'Ничего не играет');
    setTxt($('blArtist'), t ? (st.artist || st.currentTrack.artist || '') : '');
    const main = $('blMain');
    if(!main) return;
    const l = st.lyrics || {};
    const lines = l.syncedLines || [];
    const plain = l.plainLines || [];
    let idx = -1;
    if(lines.length && M.currentLyricIndex) idx = M.currentLyricIndex();
    if(lines.length && idx >= 0){
      const line = lines[idx], next = lines[idx+1];
      const start = Number(line.timeMs || 0);
      const end = (next && Number(next.timeMs) > start) ? Number(next.timeMs) : start + 4000;
      const prog = clamp((st.positionMs - start) / Math.max(500, end - start), 0, 1);
      if(window.FirmyKaraoke) window.FirmyKaraoke.render(main, line.text || '', prog);
      else setTxt(main, line.text || '');
      setTxt($('blNextLine'), next ? (next.text || '') : '');
    } else if(plain.length){
      main._firmyKara = null;
      main.textContent = plain.slice(0, 4).join('\n');
      setTxt($('blNextLine'), '');
    } else {
      main._firmyKara = null;
      setTxt(main, t ? (l.loading ? 'Ищу текст…' : 'Текст не найден') : 'Включи трек — текст появится здесь');
      setTxt($('blNextLine'), '');
    }
    const dur = st.durationMs || 0, pos = st.positionMs || 0;
    setTxt($('blTimeCur'), fmtMs(pos));
    setTxt($('blTimeDur'), fmtMs(dur));
    const pr = $('blProg');
    if(pr) pr.style.width = (dur > 0 ? clamp(pos / dur * 100, 0, 100) : 0) + '%';
    const bp = $('blPlay');
    if(bp) bp.classList.toggle('is-playing', st.playbackStatus === 'Playing');
  }
  function openBigLyrics(){
    if(!blEl) return;
    blEl.hidden = false;
    try{ renderBigLyrics(M.getState()); }catch(e){ fmErr('bigLyrics', (e && e.message) || e); }
  }
  function closeBigLyrics(){ if(blEl) blEl.hidden = true; }
  const bbl = $('btnBigLyrics'); if(bbl) bbl.addEventListener('click', openBigLyrics);
  const blc = $('bigLyricsClose'); if(blc) blc.addEventListener('click', closeBigLyrics);
  const blp = $('blPlay'); if(blp) blp.addEventListener('click', ()=>M.toggle());
  const bln = $('blNextBtn'); if(bln) bln.addEventListener('click', ()=>M.next());
  const blpr = $('blPrev'); if(blpr) blpr.addEventListener('click', ()=>M.previous());

  /* карточка текста можно свернуть (✕) — при смене трека возвращается сама */
  const lcBtn = $('btnLyricsClose');
  if(lcBtn) lcBtn.addEventListener('click', ()=>{
    const card = $('lyricsCard');
    if(card) card.hidden = true;
    toast('Текст свёрнут — вернётся со следующим треком');
  });

  /* ---- Поиск: жанры одним тапом ---- */
  document.querySelectorAll('.genre').forEach(b=>b.addEventListener('click', async ()=>{
    const g = b.getAttribute('data-genre');
    document.querySelectorAll('.genre').forEach(x=>x.classList.toggle('active', x===b));
    const inp = $('searchInput');
    if(inp) inp.value = g;
    showTab('search');
    await doSearch();
  }));

  /* ---- Поиск: играть всё / перемешать результат ---- */
  function shuffled(list){
    const a = (list || []).slice();
    for(let i = a.length - 1; i > 0; i--){ const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  const bpa = $('btnPlayAllResults');
  if(bpa) bpa.addEventListener('click', async ()=>{
    const items = searchResults || [];
    if(!items.length){ toast('Пусто — сначала найди треки'); return; }
    try{ await M.playTrack(items[0], items); showTab('home'); }
    catch(e){ toast((e && e.message) || String(e)); }
  });
  const bsr = $('btnShuffleResults');
  if(bsr) bsr.addEventListener('click', async ()=>{
    const items = searchResults || [];
    if(!items.length){ toast('Пусто — сначала найди треки'); return; }
    try{ const q = shuffled(items); await M.playTrack(q[0], q); showTab('home'); toast('Перемешано ◈'); }
    catch(e){ toast((e && e.message) || String(e)); }
  });

  /* ---- Медиа: фильтр плейлистов ---- */
  function applyPlFilter(){
    const inp = $('plSearchInput'), grid = $('plList');
    if(!inp || !grid) return;
    const q = inp.value.trim().toLowerCase();
    let shown = 0;
    Array.from(grid.children).forEach(card=>{
      const hit = !q || String(card.textContent || '').toLowerCase().indexOf(q) >= 0;
      card.hidden = !hit;
      if(hit) shown++;
    });
    const nm = $('plNoMatch');
    if(nm) nm.hidden = !(q && shown === 0);
  }
  const plsi = $('plSearchInput');
  if(plsi) plsi.addEventListener('input', applyPlFilter);
  // после любого перерендера сетки фильтр применяется заново
  const _renderPlaylists = renderPlaylists;
  renderPlaylists = async function(){ const r = await _renderPlaylists(); applyPlFilter(); return r; };

  /* ---- Медиа: играть весь открытый плейлист ---- */
  async function playDetail(shuffle){
    const tracks = (($('plTracks') && $('plTracks')._tracks) || fillDetailRows._tracks || []);
    if(!tracks.length){ toast('В плейлисте пока нет треков'); return; }
    try{
      const list = shuffle ? shuffled(tracks) : tracks;
      await M.playTrack(list[0], list);
      showTab('home');
      if(shuffle) toast('Перемешано ◈');
    }catch(e){ toast((e && e.message) || String(e)); }
  }
  const bpall = $('btnPlPlayAll'); if(bpall) bpall.addEventListener('click', ()=>playDetail(false));
  const bpsh = $('btnPlShuffle'); if(bpsh) bpsh.addEventListener('click', ()=>playDetail(true));

  /* ================= ДРУЗЬЯ (9.1) =================
     Вкладка «Друзья»: список друзей аккаунта VK (friends.get), тап по
     другу открывает ЕГО песни (audio.get по owner_id) — очередь при
     воспроизведении = ровно его треки, ничего общего не подмешивается.
     Список кэшируется на 60 с; треки каждого друга — до перезапуска. */
  function friendsView(which){
    const b=$('frBrowse'), d=$('frDetail');
    if(b) b.hidden = which!=='list';
    if(d) d.hidden = which!=='detail';
  }
  function paintFriends(){
    const box=$('frList'); if(!box) return;
    const list = renderFriends._list||[];
    const q = (($('frSearch') && $('frSearch').value)||'').trim().toLowerCase();
    const fl = q ? list.filter(f=>String(f.name).toLowerCase().includes(q)) : list;
    box.innerHTML = fl.map((f,i)=>{
      const av = f.photo
        ? '<img src="'+esc(f.photo)+'" alt="">'
        : esc((f.name||'?').charAt(0).toUpperCase());
      return '<div class="row fr" data-fri="'+i+'" style="--i:'+Math.min(i,8)+'">'+
        '<div class="r-cover fr-av">'+av+'</div>'+
        '<div class="r-meta"><div class="r-title">'+esc(f.name)+'</div>'+
        '<div class="r-sub">'+(f.online ? '<i class="fr-dot"></i>онлайн' : 'песни друга')+'</div></div>'+
        '<div class="r-dur">♪</div>'+
      '</div>';
    }).join('') || '<div class="empty">'+(q ? 'Ничего не найдено' : 'Друзей нет')+'</div>';
    box.querySelectorAll('[data-fri]').forEach(el=>{
      el.addEventListener('click', ()=>{
        const f = fl[Number(el.getAttribute('data-fri'))];
        if(f) openFriendDetail(f);
      });
    });
  }
  async function renderFriends(refresh){
    const box=$('frList'); if(!box) return;
    const req = (renderFriends._req = (renderFriends._req||0) + 1); // против гонок двойного входа
    let on=false;
    try{ on = !!(await F.getVKStatus()).connected; }catch{}
    if(req !== renderFriends._req) return;
    if(!on){
      friendsView('list');
      setTxt($('frCount'),'VK не подключён');
      box.innerHTML='<div class="empty">VK не подключён — войди во вкладке «Ещё»</div>';
      return;
    }
    let list = renderFriends._list;
    if(refresh || !list || (Date.now()-(renderFriends._at||0)) > 60000){
      box.innerHTML='<div class="empty loading">Загружаю друзей…</div>';
      try{
        const r = await F.remoteMusicFriends();
        if(req !== renderFriends._req) return; // вкладку уже переключили
        list = (r && r.items) || [];
        renderFriends._list = list;
        renderFriends._at = Date.now();
      }catch(e){
        if(req !== renderFriends._req) return;
        box.innerHTML='<div class="empty err">⚠ Не удалось загрузить друзей<br><span class="dim">'+
          esc(String((e && e.message) || e))+'</span></div>';
        setTxt($('frCount'),'ошибка загрузки');
        return;
      }
    }
    setTxt($('frCount'), list.length + ' друзей');
    paintFriends();
  }
  async function openFriendDetail(f){
    // токен запроса: если пользователь уже открыл другого друга,
    // поздний ответ НЕ должен затереть его экран (гонка 9.1)
    const req = (openFriendDetail._req = (openFriendDetail._req||0) + 1);
    try{
      friendsView('detail');
      const first = String(f.name||'').split(' ')[0] || 'друга';
      setTxt($('frDetailName'), f.name);
      setTxt($('frDetailMeta'), 'загружаю песни…');
      const box=$('frTracks');
      if(box){ box.innerHTML='<div class="empty loading">Загружаю песни '+esc(first)+'…</div>'; box._tracks = []; }
      renderFriends._tracks = renderFriends._tracks || {};
      let tracks = renderFriends._tracks[String(f.id)];
      if(!tracks){
        const res = await F.remoteMusicFriendTracksAll(f.id);
        if(req !== openFriendDetail._req) return; // это уже чужой экран
        tracks = (res && res.items) || [];
        renderFriends._tracks[String(f.id)] = tracks;
      }
      if(req !== openFriendDetail._req) return;
      setTxt($('frDetailMeta'), tracks.length + ' треков');
      if(!tracks.length){
        if(box) box.innerHTML='<div class="empty">У '+esc(first)+' нет доступных песен</div>';
        return;
      }
      fillDetailRows(tracks, async (i,list)=>{
        await M.playTrack(list[i], list); // очередь = ТОЛЬКО его треки
      }, box);
    }catch(e){
      if(req !== openFriendDetail._req) return; // опоздавшая ошибка чужого друга
      const box=$('frTracks');
      if(box) box.innerHTML='<div class="empty err">⚠ Не удалось загрузить песни<br><span class="dim">'+
        esc(String((e && e.message) || e))+'</span></div>';
      console.warn('friendTracks', e);
    }
  }
  const frBackBtn=$('frBack'); if(frBackBtn) frBackBtn.addEventListener('click', ()=>friendsView('list'));
  const frSearchEl=$('frSearch'); if(frSearchEl) frSearchEl.addEventListener('input', paintFriends);
  const frRefreshBtn=$('btnFrRefresh');
  if(frRefreshBtn) frRefreshBtn.addEventListener('click', ()=>renderFriends(true));
  async function playFriendDetail(shuffle){
    const tracks = (($('frTracks') && $('frTracks')._tracks) || []);
    if(!tracks.length){ toast('Песен нет'); return; }
    try{
      const list = shuffle ? shuffled(tracks) : tracks;
      await M.playTrack(list[0], list);
      showTab('player'); // отдельный плеер → смахивание вниз вернёт сюда
      if(shuffle) toast('Перемешано ◈');
    }catch(e){ toast((e && e.message) || String(e)); }
  }
  const frpa=$('frPlayAll'); if(frpa) frpa.addEventListener('click', ()=>playFriendDetail(false));
  const frsh=$('frShuffle'); if(frsh) frsh.addEventListener('click', ()=>playFriendDetail(true));

  /* ---- Ещё: очистка данных ---- */
  const bch = $('btnClearHistory');
  if(bch) bch.addEventListener('click', ()=>{
    try{ localStorage.removeItem(QH_KEY); }catch{}
    renderFindHint();
    toast('История поиска очищена');
  });
  const brc = $('btnResetCache');
  if(brc) brc.addEventListener('click', ()=>{
    try{ localStorage.removeItem('firmypower-listening-history'); }catch{}
    try{ localStorage.removeItem(QH_KEY); }catch{}
    renderFindHint();
    toast('Кэш очищен — настройки сохранены');
  });

  /* ================= state wiring ================= */
  let homeTick = false;
  let queueTick = false;
  M.onState(()=>{
    syncAll();
    // очередь на вкладке Плейлисты: раньше перестраивалась на КАЖДОМ
    // emit (4 раза в секунду) — теперь не чаще раза в 900мс и только
    // если вкладка реально открыта
    if(activeTab==='playlists' && !queueTick){
      queueTick = true;
      setTimeout(()=>{ queueTick=false; if(activeTab==='playlists') renderQueue(); }, 900);
    }
    // главная: герой/статистика живут вместе с плеером, но не на каждое событие
    if(activeTab==='home' && !homeTick){
      homeTick = true;
      setTimeout(()=>{ homeTick=false; if(activeTab==='home') renderHome(); }, 900);
    }
  });

  // позиция/время обновляются даже без событий движка
  // (syncAll() уже вызывает renderLyrics на каждом state-событии)
  setInterval(()=>{
    const st = M.getState();
    if(!st.currentTrack) return;
    if(bigLyricsOpen()){ try{ renderBigLyrics(st); }catch{ /* noop */ } }
    const posMs = st.positionMs||0, durMs = st.durationMs||0;
    const seekEl = $('seek');
    // Seek обновляет renderNowPlaying на каждом timeupdate (4 раза/с).
    // Интервал — только страховка, когда движок молчит: не дублируем запись
    // в стиль, иначе ползунок перерисовывается вдвое чаще нужного.
    if(seekEl && !seekEl._dragging && (Date.now() - (seekEl._lastRender||0)) > 400){
      const sv = durMs>0 ? Math.round((posMs/durMs)*1000) : 0;
      if(Number(seekEl.value)!==sv) seekEl.value = sv;
      seekEl._lastRender = Date.now();
      seekEl.style.setProperty('--seek-pct', (durMs>0 ? (posMs/durMs)*100 : 0)+'%');
    }
    setTxt($('timeCur'), fmtMs(posMs));
    setTxt($('timeDur'), fmtMs(durMs));
    const mpb=$('miniProg');
    // transform вместо width: анимация ширины заставляла layout на каждом
    // кадре, scaleX считает только композитор GPU. Пишем только при сдвиге —
    // на паузе интервал вообще молчит (transform не меняется).
    if(mpb){
      const tf = 'scaleX(' + (durMs>0 ? Math.min(1, posMs/durMs) : 0).toFixed(3) + ')';
      if(mpb.style.transform !== tf) mpb.style.transform = tf;
    }
  }, 500);

  /* ================= ДИАГНОСТИКА (Настройки) =================
     Одна кнопка вместо десяти скриншотов: состояние сборки, хранилища,
     моста, токена, плейлистов, последние запросы к VK и ошибки JS. */
  async function buildDiagnostics(){
    const L = [];
    const add = (k, v)=>L.push(k + ': ' + v);
    const ver = document.documentElement.getAttribute('data-version') || '?';
    const bld = document.documentElement.getAttribute('data-build') || '?';
    add('Сборка', ver + ' (build ' + bld + ')');
    add('Время', new Date().toLocaleString());
    try{ localStorage.setItem('__fm_probe', '1'); localStorage.removeItem('__fm_probe'); add('localStorage', 'работает'); }
    catch(e){ add('localStorage', 'НЕ РАБОТАЕТ: ' + e.message); }
    const nativeOk = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.native);
    add('Нативный мост', nativeOk ? 'есть' : 'НЕТ (!)');
    add('FirmyMobileNative', window.FirmyMobileNative ? Object.keys(window.FirmyMobileNative).join(', ') : 'НЕТ (!)');
    add('Зеркало хранилища', Object.keys(window.__firmyNativeStore || {}).length + ' ключей');
    add('firmy / FirmyMusic', (window.firmy ? 'ok' : 'НЕТ (!)') + ' / ' + (window.FirmyMusic ? 'ok' : 'НЕТ (!)'));
    try{
      const s = await F.getSettings();
      const tok = String(s.vkAccessToken || '');
      add('Токен VK', tok ? ('есть, ' + tok.length + ' симв., user_id=' + (s.vkUserId || 'пусто')) : 'НЕТ (!)');
    }catch(e){ add('Токен VK', 'ошибка чтения: ' + ((e && e.message) || e)); }
    try{
      if(F.getBlessStatus) add('Лечение VK (audio.*)', F.getBlessStatus().status);
    }catch(e){ add('Лечение VK', 'ошибка: ' + ((e && e.message) || e)); }
    const bl = window.__fmBlessLog || [];
    bl.slice(-6).forEach(x => L.push('   · ' + x));
    try{
      const st = M.getState();
      add('Текущий трек', st.currentTrack ? (st.currentTrack.title + ' — ' + st.currentTrack.artist) : 'нет');
      add('Очередь', ((st.currentQueue || []).length) + ' треков');
    }catch(e){ add('Плеер', 'getState: ' + ((e && e.message) || e)); }
    try{
      const a = M.audio;
      add('Аудио-элемент', (a ? (a.paused ? 'пауза' : 'играет') : '?')
        + ' · src=' + String((a && (a.currentSrc || a.src)) || '').slice(0, 60));
    }catch(e){ add('Аудио-элемент', 'ошибка: ' + ((e && e.message) || e)); }
    const bgl = window.__fmBgLog || [];
    add('Фоновый лог', bgl.length ? ('последние ' + Math.min(16, bgl.length)) : 'нет данных');
    bgl.slice(-16).forEach(x => L.push('   · ' + x));
    try{
      const pls = await M.listPlaylists();
      add('Плейлисты', pls.length ? pls.map(p => p.name + ' (' + (p.tracks || []).length + ')').join(', ') : 'НЕТ (!)');
    }catch(e){ add('Плейлисты', 'ошибка: ' + ((e && e.message) || e)); }
    const log = window.__fmNetLog || [];
    add('Запросы к VK', log.length ? ('последние ' + Math.min(8, log.length)) : 'нет данных');
    log.slice(-8).forEach(e => L.push('   · ' + e.m + ' → ' + (e.ok ? 'OK' : 'ОШИБКА') + ' · ' + e.ms + ' мс · ' + e.info));
    add('Последняя сетевая ошибка', window.__firmyLastNetError || 'нет');
    const errs = window.__fmErrors || [];
    add('Ошибки JS', errs.length ? '' : 'нет');
    errs.slice(-8).forEach(x => L.push('   · ' + x));
    return L.join('\n');
  }
  function showDiagnostics(text){
    const out = $('diagOut');
    if(!out) return;
    out.hidden = false;
    out.textContent = text;
    try{ out.scrollIntoView({ behavior:'smooth', block:'center' }); }catch{}
  }
  async function runDiagnostics(){
    showDiagnostics('Собираю диагностику…');
    try{ showDiagnostics(await buildDiagnostics()); }
    catch(e){ showDiagnostics('Диагностика не собралась: ' + ((e && e.message) || e)); }
  }
  async function vkProbe(){
    showDiagnostics('Проверяю VK…');
    const lines = ['— ПРОВЕРКА VK · ' + new Date().toLocaleTimeString() + ' —'];
    try{
      const st = await F.getVKStatus();
      // ВАЖНО: getSettings() — async: без await здесь читался промис
      // и строка всегда врала «токен: НЕТ» при подключённом аккаунте (баг 4.8).
      const s = (F.getSettings && await F.getSettings()) || {};
      const tok = String(s.vkAccessToken || '');
      lines.push('токен: ' + (tok ? ('есть, ' + tok.length + ' симв., ' + tok.slice(0,6) + '…') : 'НЕТ') + (st.userId ? (' · id' + st.userId) : ''));
      // Какой способ входа дал токен — важно для диагностики: audio.*
      // VK отдаёт только для входа по паролю (grant_type=password).
      lines.push('способ входа: ' + (s.vkAuthMethod || 'неизвестен (окно/Safari/ручной)'));
    }catch{}
    try{ const v = await F.verifyVK(); lines.push('account.get: ' + (v.ok ? ('OK, id=' + (v.userId || '?')) : ('ОШИБКА: ' + v.error))); }
    catch(e){ lines.push('account.get: ИСКЛЮЧЕНИЕ: ' + ((e && e.message) || e)); }
    try{ const r = await F.remoteMusicMyTracks(5, 0); const n = (r && r.items && r.items.length) || 0; lines.push('audio.get (мои треки): ' + (n ? ('OK, ' + n + ' треков') : 'OK, но 0 треков')); }
    catch(e){ lines.push('audio.get (мои треки): ОШИБКА: ' + ((e && e.message) || e)); }
    try{ const r = await F.remoteMusicSearch('love', 'vk', 5, 0); const n = (r && r.items && r.items.length) || 0; lines.push('audio.search: ' + (n ? ('OK, ' + n + ' треков') : 'OK, но 0 результатов')); }
    catch(e){ lines.push('audio.search: ОШИБКА: ' + ((e && e.message) || e)); }
    try{ if(F.getBlessStatus) lines.push('лечение VK: ' + F.getBlessStatus().status); }catch{}
    try{ showDiagnostics(lines.join('\n') + '\n\n' + await buildDiagnostics()); }
    catch(e){ showDiagnostics(lines.join('\n')); }
  }
  const bd = $('btnDiag'); if(bd) bd.addEventListener('click', ()=>runDiagnostics());
  const bv = $('btnDiagVk'); if(bv) bv.addEventListener('click', ()=>vkProbe());
  const bc = $('btnDiagCopy'); if(bc) bc.addEventListener('click', async ()=>{
    const out = $('diagOut');
    const t = (out && out.textContent) || '';
    if(!t || out.hidden){ toast('Сначала нажми «ПОКАЗАТЬ ДИАГНОСТИКУ»'); return; }
    try{
      if(F.copyText) await F.copyText(t);
      else if(navigator.clipboard) await navigator.clipboard.writeText(t);
      toast('Скопировано — вставь в чат');
    }catch(e){ toast('Копирование недоступно: ' + ((e && e.message) || e)); }
  });

  async function init(){
    let saved = null;
    try{ saved = localStorage.getItem(THEME_KEY) || localStorage.getItem('fm3-theme') || null; }catch{}
    try{ applyTheme(THEME_MIGRATE[saved] || saved || 'pulse'); }catch(e){ fmErr('theme', (e && e.message) || e); }
    const vc = $('verChip');
    if(vc){
      const b = document.documentElement.getAttribute('data-build');
      const v = document.documentElement.getAttribute('data-version') || '9.1';
      vc.textContent = b ? (v+' · b'+b) : v;
    }
    // Каждый шаг изолирован: раньше одно исключение в syncAll() убивало
    // весь init() — плейлисты/кнопки оставались пустыми без единой подсказки.
    try{ await refreshVkStatus(); }catch(e){ fmErr('init:vkStatus', (e && e.message) || e); }
    try{ await M.init(); }catch(e){ fmErr('init:player', (e && e.message) || e); }
    try{ syncAll(); }catch(e){ fmErr('init:syncAll', (e && e.message) || e); }
    try{ renderFindHint(); }catch(e){ fmErr('init:findHint', (e && e.message) || e); }
    try{ await renderHome(); }catch(e){ fmErr('init:home', (e && e.message) || e); }
    try{ await renderPlaylists(); }catch(e){ fmErr('init:playlists', (e && e.message) || e); }
    setTimeout(()=>{
      if(document.documentElement.getAttribute('data-build')!== '37') toast('⚠ Не совпадает сборка интерфейса');
    }, 800);
    if((window.__fmErrors || []).length){
      toast('⚠ Ошибки JS — смотри Настройки → ДИАГНОСТИКА');
    }
  }
  init().catch(e=>{ fmErr('init', (e && e.message) || e); console.error(e); toast('Ошибка запуска: '+(e.message||e)); });
})();
