'use strict';
/* FirmyMusic 4.6 — LIQUID GLASS UI (полный редизайн).
   Вкладки: ГЛАВНАЯ / ПОИСК / МЕДИА / ЕЩЁ + мини-плеер + полноэкранный плеер.
   Движок отдаёт state: currentTrack / positionMs / durationMs /
   playbackStatus / currentQueue / wave (см. music-player.js snapshot).
   3 способа входа: (1) окно OAuth в приложении, (2) Safari + буфер обмена,
   (3) токен вручную. Токен ВСЕГДА проверяется через account.get ДО сохранения. */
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

  const screens = ['home','search','playlists','settings'];
  let activeTab = 'home';
  let playerOpen = false;
  let searchResults = [];
  let lastListKind = 'my'; // 'my' | 'rec' | 'search' | 'fav' | 'history'
  let listNote = '';       // причина «список пуст» — переживает переключение вкладок

  /* ================= helpers ================= */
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

  /* ================= tabs + полноэкранный плеер ================= */
  function showTab(name){
    // «плеер» — больше не вкладка, а оверлей поверх интерфейса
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
  }
  function openPlayer(){
    playerOpen = true;
    const ov = $('screen-player');
    if(ov){ ov.classList.add('open'); ov.setAttribute('aria-hidden','false'); }
    try{ renderLyrics(M.getState()); }catch{}
  }
  function closePlayer(){
    if(!playerOpen) return;
    playerOpen = false;
    const ov = $('screen-player');
    if(ov){ ov.classList.remove('open'); ov.setAttribute('aria-hidden','true'); }
  }
  document.querySelectorAll('.dock-btn[data-tab]').forEach(b=>b.addEventListener('click', ()=>showTab(b.dataset.tab)));
  const pc = $('btnPlayerClose'); if(pc) pc.addEventListener('click', closePlayer);
  const pq = $('btnPlayerQueue'); if(pq) pq.addEventListener('click', ()=>showTab('playlists'));

  /* ================= toast ================= */
  let toastTimer = null;
  function toast(msg){
    let el = document.getElementById('toast');
    if(!el){ el=document.createElement('div'); el.id='toast'; document.body.appendChild(el); }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(()=>{ el.style.opacity='0'; }, 2200);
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
    $('searchList').innerHTML = '<div class="empty">Загружаю твою музыку из VK…</div>';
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
        await refreshVkStatus();
        const v = await (F.verifyVK ? F.verifyVK() : {ok:true});
        if(v && v.ok){ toast('VK подключён ✓'); await autoLoadMusic(); }
        else { toast(v && v.error ? ('⚠ '+v.error) : 'VK подключён'); await autoLoadMusic(); }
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
    $('nowTitle').textContent = title;
    $('nowArtist').textContent = artist;

    const cover = artSrc(t) || (typeof st.artwork==='string' ? st.artwork : null);
    const cov = $('nowCover');
    if(cover){
      if(cov.dataset.src !== cover){
        cov.innerHTML = '<img src="'+esc(cover)+'" alt="">';
        cov.dataset.src = cover;
      }
      const g=$('nowGlow');
      g.style.background = "url('"+String(cover).replace(/'/g,"\\'")+"') center/cover no-repeat";
      g.style.opacity = '.8';
    } else {
      if(cov.dataset.src){ cov.innerHTML = '<span class="art-note">♪</span>'; cov.dataset.src=''; }
      const g=$('nowGlow');
      g.style.background = 'linear-gradient(135deg, rgba(139,164,255,.5), rgba(95,230,255,.32))';
      g.style.opacity = '.6';
    }

    const playing = isPlaying(st);
    const stopped = !t;
    $('playIcon').textContent = playing ? '⏸' : '▶';
    $('btnPlay').classList.toggle('is-playing', playing);
    const scr = $('screen-player'); if(scr) scr.classList.toggle('is-playing', playing);
    $('tagState').textContent = stopped ? 'STOP' : (playing ? 'PLAY' : 'PAUSE');
    $('tagState').classList.toggle('live', playing);
    $('tagSrc').textContent = srcTag(t);
    $('btnShuffle').classList.toggle('active', !!st.shuffle);
    $('btnRepeat').classList.toggle('active', !!st.repeat && st.repeat!=='off');
    $('repeatIcon').textContent = st.repeat==='one' ? '1' : '';
    $('speedLabel').textContent = (st.speed||1)+'x';
    const sp=$('speedSelect'); if(sp) sp.value = String(st.speed||1);

    const volPct = Math.round((st.volume ?? 0.85)*100);
    const vol=$('vol');
    if(vol){ if(document.activeElement!==vol) vol.value = volPct; vol.style.setProperty('--seek-pct', volPct+'%'); }
    const vol2=$('volSet');
    if(vol2){ if(document.activeElement!==vol2) vol2.value = volPct; vol2.style.setProperty('--seek-pct', volPct+'%'); }

    const posMs = st.positionMs||0, durMs = st.durationMs||0;
    $('timeCur').textContent = fmtMs(posMs);
    $('timeDur').textContent = fmtMs(durMs);
    const seek = $('seek');
    if(seek && !seek._dragging){
      seek.value = durMs>0 ? Math.round((posMs/durMs)*1000) : 0;
      seek.style.setProperty('--seek-pct', (durMs>0 ? (posMs/durMs)*100 : 0) + '%');
    }

    $('btnWave').classList.toggle('active', !!st.wave);

    const q = st.currentQueue || [];
    const qm=$('queueMeta'); if(qm) qm.textContent = q.length ? (q.length+' треков') : 'Пусто';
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

    if(!track){
      $('lyricsStatus').textContent = '—';
      box._firmyKara = null;
      box.textContent = 'Включи трек — текст появится здесь';
      $('lyricsNext').textContent = '';
      return;
    }
    if(l.transcribing){ $('lyricsStatus').textContent = 'слушаю…'; }
    else if(l.loading){ $('lyricsStatus').textContent = 'ищу…'; }
    else if(l.found && lines.length){ $('lyricsStatus').textContent = 'синхронно'; }
    else if(l.found && plain.length){ $('lyricsStatus').textContent = 'текст'; }
    else { $('lyricsStatus').textContent = 'нет текста'; }

    let idx = -1;
    if(lines.length && M.currentLyricIndex) idx = M.currentLyricIndex();

    if(lines.length && idx>=0){
      const line = lines[idx];
      const next = lines[idx+1];
      const start = Number(line.timeMs||0);
      const end = (next && Number(next.timeMs)>start) ? Number(next.timeMs) : start + 4000;
      const prog = clamp((posMs - start) / Math.max(500, end - start), 0, 1);
      if(window.FirmyKaraoke) window.FirmyKaraoke.render(box, line.text||'', prog);
      else box.textContent = line.text||'';
      $('lyricsNext').textContent = next ? (next.text||'') : '';
    } else if(plain.length){
      box._firmyKara = null;
      box.textContent = plain.slice(0,2).join('\n');
      $('lyricsNext').textContent = plain[2] || '';
    } else {
      box._firmyKara = null;
      box.textContent = st.playbackStatus==='Playing' ? 'Текст не найден' : 'Нет текста для этого трека';
      $('lyricsNext').textContent = '';
    }
  }

  function syncAll(){
    const st = M.getState();
    renderNowPlaying(st);
    renderLyrics(st);
    if(window.FirmyMobileBridge) window.FirmyMobileBridge.syncMediaSession(st);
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

  function applyVolume(val){ M.setVolume(clamp(Number(val)||0, 0, 1)); }
  function fillRange(el){
    if(!el) return;
    const max = Number(el.max)||100;
    el.style.setProperty('--seek-pct', (clamp(Number(el.value)||0,0,max)/max*100)+'%');
  }
  $('vol').addEventListener('input', e=>{ fillRange(e.target); applyVolume(Number(e.target.value)/100); });
  const volSet=$('volSet');
  if(volSet) volSet.addEventListener('input', e=>{ fillRange(e.target); applyVolume(Number(e.target.value)/100); });

  const seek = $('seek');
  seek.addEventListener('pointerdown', ()=>{ seek._dragging=true; });
  seek.addEventListener('pointerup', ()=>{ seek._dragging=false; M.seekPercent(Number(seek.value)/1000); });
  seek.addEventListener('pointercancel', ()=>{ seek._dragging=false; });
  seek.addEventListener('change', ()=>{ seek._dragging=false; M.seekPercent(Number(seek.value)/1000); });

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
  // ---- кнопка входа на Главной ----
  const mvk=$('btnVkHome'); if(mvk) mvk.addEventListener('click', doLogin);

  /* ================= search ================= */
  async function doSearch(){
    const q = $('searchInput').value.trim();
    if(!q){ toast('Введи запрос'); return false; }
    lastListKind = 'search';
    $('searchList').innerHTML = '<div class="empty">Ищу…</div>';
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
    $('searchList').innerHTML = '<div class="empty">'+label+'</div>';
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
      return '<div class="row'+(playing?' playing':'')+'" data-si="'+i+'">'+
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
  async function renderPlaylists(){
    try{
      const pls = await M.listPlaylists();
      $('plCount').textContent = pls.length + ' плейлист(ов)';
      $('plList').innerHTML = pls.map(p=>
        '<div class="pl-card" data-pl="'+esc(p.id)+'">'+
          '<div class="pl-ico">≡</div>'+
          '<div class="pl-t">'+esc(p.name)+'</div>'+
          '<div class="pl-s">'+((p.tracks||[]).length)+' треков</div>'+
          '<button class="pl-x" data-pldel="'+esc(p.id)+'" title="Удалить">✕</button>'+
        '</div>'
      ).join('') || '<div class="empty">Нет плейлистов — создай первый</div>';
      $('plList').querySelectorAll('[data-pl]').forEach(el=>{
        el.addEventListener('click', async (e)=>{
          if(e.target && e.target.closest('[data-pldel]')) return;
          await M.setPlaylist(el.getAttribute('data-pl'));
          renderQueue();
          toast('Плейлист выбран');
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
          renderPlaylists(); renderQueue();
          toast('Плейлист удалён');
        });
      });
    }catch(e){ console.warn(e); }
    renderQueue();
  }

  async function renderQueue(){
    const st = M.getState();
    const q = st.currentQueue || [];
    const curId = (st.currentTrack||{}).id;
    const qt=$('queueTitle'); if(qt) qt.textContent = 'ОЧЕРЕДЬ';
    if(!q.length){ $('queueList').innerHTML = '<div class="empty">Очередь пуста. Добавь треки из поиска или файлом.</div>'; return; }
    $('queueList').innerHTML = q.slice(0,200).map((t,i)=>{
      const cover = t.cover ? '<img src="'+esc(t.cover)+'" alt="">' : '♪';
      const playing = t.id!=null && String(t.id)===String(curId);
      return '<div class="row'+(playing?' playing':'')+'" data-qi="'+i+'">'+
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
        renderQueue();
      });
    });
  }

  $('btnNewPl').addEventListener('click', async ()=>{
    const name = await uiPrompt({ title:'Новый плейлист', placeholder:'Название', value:'Новый плейлист', ok:'Создать' });
    if(!name) return;
    await M.createPlaylist(name);
    renderPlaylists();
  });
  $('btnAddFile').addEventListener('click', async ()=>{
    try{ await M.addFiles(); renderQueue(); toast('Файлы добавлены'); }
    catch(e){ toast(e.message||String(e)); }
  });
  $('btnAddUrl').addEventListener('click', async ()=>{
    const url = $('urlInput').value.trim(); if(!url) return;
    try{ await M.addUrl(url); $('urlInput').value=''; renderQueue(); toast('Добавлено'); }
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
      const h = Math.max(6, Math.round(((g+12)/24)*100));
      return '<div class="eq-col">'+
        '<div class="eq-val">'+(g>0?'+':'')+g.toFixed(0)+'</div>'+
        '<div class="eq-bar-wrap"><div class="eq-bar" style="height:'+h+'%"></div></div>'+
        '<input class="eq-slider" data-eqb="'+i+'" type="range" min="-12" max="12" step="1" value="'+g+'">'+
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
        col.querySelector('.eq-bar').style.height = Math.max(6, Math.round(((val+12)/24)*100))+'%';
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
     ГЛАВНАЯ (новая вкладка): герой, быстрый доступ, рекомендации,
     недавние слушания, статистика, баннер входа в VK.
     ============================================================ */
  let homeRecsCache = null;
  let homeRecsFailed = false;
  function greeting(){
    const h = new Date().getHours();
    if(h < 5)  return 'ДОБРОЙ НОЧИ';
    if(h < 12) return 'ДОБРОЕ УТРО';
    if(h < 18) return 'ДОБРЫЙ ДЕНЬ';
    return 'ДОБРЫЙ ВЕЧЕР';
  }
  function hcardHTML(t, i){
    const cover = t.cover ? '<img src="'+esc(t.cover)+'" alt="">' : '♪';
    return '<button class="hcard" data-h="'+i+'">'+
      '<div class="hc-cover">'+cover+'</div>'+
      '<div class="hc-t">'+esc(t.title||'Без названия')+'</div>'+
      '<div class="hc-s">'+esc(t.artist||'')+'</div>'+
    '</button>';
  }
  function bindHCards(box, list){
    box.querySelectorAll('[data-h]').forEach(b=>b.addEventListener('click', async ()=>{
      const i = Number(b.getAttribute('data-h'));
      const t = list[i]; if(!t) return;
      try{ await M.playTrack(t, list); openPlayer(); }
      catch(e){ toast((e && e.message) || String(e)); }
    }));
  }
  function lastTrackOf(){
    const hist = (M.getListeningHistory && M.getListeningHistory()) || [];
    return hist[0] && hist[0].track ? { track: hist[0].track, pool: hist.map(x=>x.track).filter(Boolean) } : null;
  }
  async function renderHome(){
    try{ const k=$('homeKicker'); if(k) k.textContent = greeting(); }catch{}

    // герой: текущий трек → последний прослушанный → приглашение
    const hero = $('homeHero');
    if(hero){
      const t = (M.getState() || {}).currentTrack;
      const last = lastTrackOf();
      if(t){
        const cover = artSrc(t);
        hero.innerHTML = '<div class="hh-empty">'+
          '<div class="hh-cover">'+(cover ? '<img src="'+esc(cover)+'" alt="">' : '♪')+'</div>'+
          '<div class="hh-txt"><div class="hh-k">ПРОДОЛЖИТЬ</div>'+
          '<div class="hh-t">'+esc(t.title||'')+'</div>'+
          '<div class="hh-s">'+esc(t.artist||'')+'</div></div>'+
          '<button class="hh-go" data-hh="open">▶</button></div>';
      } else if(last){
        const cover = artSrc(last.track);
        hero.innerHTML = '<div class="hh-empty">'+
          '<div class="hh-cover">'+(cover ? '<img src="'+esc(cover)+'" alt="">' : '♪')+'</div>'+
          '<div class="hh-txt"><div class="hh-k">ПОСЛЕДНИЙ ТРЕК</div>'+
          '<div class="hh-t">'+esc(last.track.title||'')+'</div>'+
          '<div class="hh-s">'+esc(last.track.artist||'')+'</div></div>'+
          '<button class="hh-go" data-hh="play-last">▶</button></div>';
      } else {
        hero.innerHTML = '<div class="hh-empty">'+
          '<div class="hh-ico">♪</div>'+
          '<div class="hh-txt"><div class="hh-k">FIRMY MUSIC</div>'+
          '<div class="hh-t">Твоя музыка из VK</div>'+
          '<div class="hh-s">Войди в VK или найди трек в Поиске</div></div></div>';
      }
      hero.querySelectorAll('[data-hh]').forEach(b=>b.addEventListener('click', async ()=>{
        const mode = b.getAttribute('data-hh');
        if(mode==='open'){ openPlayer(); return; }
        const lt = lastTrackOf();
        if(lt){ try{ await M.playTrack(lt.track, lt.pool); openPlayer(); }catch(e){ toast((e&&e.message)||String(e)); } }
        else toast('История пуста — послушай музыку');
      }));
    }

    // статистика
    const stats = $('homeStats');
    if(stats){
      const histN = ((M.getListeningHistory && M.getListeningHistory()) || []).length;
      const qN = ((M.getState() || {}).currentQueue || []).length;
      stats.innerHTML =
        '<div class="stat"><b>'+favs.length+'</b><span>избранное</span></div>'+
        '<div class="stat"><b>'+histN+'</b><span>прослушано</span></div>'+
        '<div class="stat"><b>'+qN+'</b><span>в очереди</span></div>';
    }

    // рекомендации (кэшируем, чтобы не дёргать VK на каждый показ)
    const recsBox = $('homeRecs');
    if(recsBox){
      if(homeRecsCache && homeRecsCache.length){
        recsBox.innerHTML = homeRecsCache.slice(0,10).map(hcardHTML).join('');
        bindHCards(recsBox, homeRecsCache);
      } else if(!recsBox.dataset.loading && !homeRecsFailed){
        recsBox.dataset.loading = '1';
        try{
          const r = await F.remoteMusicRecommendations(20);
          homeRecsCache = ((r && r.items) || []).filter(Boolean);
        }catch{ homeRecsCache = []; }
        delete recsBox.dataset.loading;
        if(homeRecsCache && homeRecsCache.length){
          recsBox.innerHTML = homeRecsCache.slice(0,10).map(hcardHTML).join('');
          bindHCards(recsBox, homeRecsCache);
        } else {
          homeRecsFailed = true; // входа нет — не дёргаем VK на каждый показ Главной
          recsBox.innerHTML = '<div class="empty">Рекомендации недоступны — войди в VK</div>';
        }
      }
    }

    // недавние слушания
    const recBox = $('homeRecent');
    if(recBox){
      const hist = ((M.getListeningHistory && M.getListeningHistory()) || [])
        .map(x=>x.track).filter(Boolean).slice(0,10);
      if(hist.length){
        recBox.innerHTML = hist.map(hcardHTML).join('');
        bindHCards(recBox, hist);
      } else {
        recBox.innerHTML = '<div class="empty">История появится после первого трека</div>';
      }
    }

    // баннер входа
    const hv = $('homeVk');
    if(hv){
      try{ const s = await F.getVKStatus(); hv.hidden = !!s.connected; }
      catch{ hv.hidden = true; }
    }
  }

  // плитки быстрого доступа + ссылки «ВСЕ →»
  document.querySelectorAll('[data-home]').forEach(b=>b.addEventListener('click', ()=>{
    const a = b.getAttribute('data-home');
    if(a==='my'){ showTab('search'); loadList('my', ()=>F.remoteMusicMyTracks(200,0), 'Загружаю мои треки…'); }
    else if(a==='rec'){ showTab('search'); loadList('rec', ()=>F.remoteMusicRecommendations(60), 'Загружаю рекомендации…'); }
    else if(a==='fav'){
      showTab('search');
      lastListKind='fav'; searchResults = favs.slice();
      renderSearchResults(searchResults);
      if(!favs.length) toast('В избранном пока пусто');
    }
    else if(a==='history'){
      showTab('search');
      lastListKind='history';
      const h = (M.getListeningHistory && M.getListeningHistory()) || [];
      searchResults = h.map(x=>x.track).filter(Boolean);
      renderSearchResults(searchResults);
      if(!searchResults.length) toast('История пуста — послушай музыку');
    }
    else if(a==='wave'){
      (async ()=>{
        try{
          if(!M.getState().wave){ await M.startWave(); toast('Моя волна запущена ≈'); }
          openPlayer();
        }catch(e){ toast((e && e.message) || String(e)); }
      })();
    }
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


  /* ================= state wiring ================= */
  let homeTick = false;
  M.onState(()=>{
    syncAll();
    if(activeTab==='playlists') renderQueue();
    // главная: герой/статистика живут вместе с плеером, но не на каждое событие
    if(activeTab==='home' && !homeTick){
      homeTick = true;
      setTimeout(()=>{ homeTick=false; if(activeTab==='home') renderHome(); }, 900);
    }
  });

  // позиция/время обновляются даже без событий движка
  setInterval(()=>{
    const st = M.getState();
    if(!st.currentTrack) return;
    const posMs = st.positionMs||0, durMs = st.durationMs||0;
    const seekEl = $('seek');
    if(seekEl && !seekEl._dragging){
      seekEl.value = durMs>0 ? Math.round((posMs/durMs)*1000) : 0;
      seekEl.style.setProperty('--seek-pct', (durMs>0 ? (posMs/durMs)*100 : 0)+'%');
    }
    $('timeCur').textContent = fmtMs(posMs);
    $('timeDur').textContent = fmtMs(durMs);
    const mpb=$('miniProg');
    if(mpb) mpb.style.width = (durMs>0 ? (posMs/durMs)*100 : 0) + '%';
    if(playerOpen) renderLyrics(st);
  }, 500);

  function startLyricLoop(){
    const tick = ()=>{
      try{
        const st = M.getState();
        if(st && st.playbackStatus==='Playing' && playerOpen) renderLyrics(st);
      }catch{}
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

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
      const v = document.documentElement.getAttribute('data-version') || '4.6';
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
    try{ startLyricLoop(); }catch(e){ fmErr('init:lyrics', (e && e.message) || e); }
    setTimeout(()=>{
      if(document.documentElement.getAttribute('data-build')!=='14') toast('⚠ Не совпадает сборка интерфейса');
    }, 800);
    if((window.__fmErrors || []).length){
      toast('⚠ Ошибки JS — смотри Настройки → ДИАГНОСТИКА');
    }
  }
  init().catch(e=>{ fmErr('init', (e && e.message) || e); console.error(e); toast('Ошибка запуска: '+(e.message||e)); });
})();
