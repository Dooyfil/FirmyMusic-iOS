'use strict';
/* FirmyMusic 3.0 — Aurora UI (полный рерайт).
   Важно: движок отдаёт state с полями currentTrack / positionMs / durationMs /
   playbackStatus / currentQueue / wave — старый UI читал несуществующие
   st.track / st.playing / st.currentTime, из-за чего экран не обновлялся. */
(function(){
  const $ = (id)=>document.getElementById(id);
  const M = window.FirmyMusic;
  const F = window.firmy;

  const screens = ['player','search','playlists','settings'];
  let activeTab = 'player';
  let searchResults = [];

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

  /* ================= tabs ================= */
  function showTab(name){
    activeTab = name;
    screens.forEach(sc=>{
      const el = $('screen-'+sc);
      if(el) el.classList.toggle('active', sc===name);
      const btn = document.querySelector('.dock-btn[data-tab="'+sc+'"]');
      if(btn) btn.classList.toggle('active', sc===name);
    });
    if(name==='playlists') renderPlaylists();
    if(name==='search') renderSearchResults(searchResults);
  }
  document.querySelectorAll('.dock-btn[data-tab]').forEach(b=>b.addEventListener('click', ()=>showTab(b.dataset.tab)));

  /* ================= toast ================= */
  let toastTimer = null;
  function toast(msg){
    let el = document.getElementById('toast');
    if(!el){ el=document.createElement('div'); el.id='toast'; document.body.appendChild(el); }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(()=>{ el.style.opacity='0'; }, 1900);
  }
  window.toast = toast;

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
    if(!sleepAt){ bar.hidden = true; label.textContent = 'Сон'; return; }
    const left = Math.max(0, sleepAt - Date.now());
    const m = Math.floor(left/60000), s = Math.floor((left%60000)/1000);
    bar.hidden = false;
    $('sleepInfo').textContent = 'Таймер сна: пауза через ' + m + ':' + String(s).padStart(2,'0');
    label.textContent = 'Сон ' + m + 'м';
  }
  setInterval(()=>{ if(sleepAt) updateSleepUI(); }, 1000);

  /* ================= VK ================= */
  async function refreshVkStatus(){
    try{
      const st = await F.getVKStatus();
      const connected = !!st.connected;
      $('vkStatusText').textContent = connected ? ('VK подключён' + (st.userId ? ' · id'+st.userId : '')) : 'VK не подключён';
      $('vkStatusFull').textContent = connected ? ('Подключён (id: '+(st.userId||'—')+')') : 'Не подключён';
      $('btnVkLabel').textContent = connected ? 'VK ✓' : 'Войти';
      $('btnVk2Label').textContent = connected ? 'Переподключить' : 'Войти';
      $('btnVk').classList.toggle('connected', connected);
    }catch(e){ console.warn('vkStatus', e); }
  }

  async function autoLoadMusic(){
    showTab('search');
    $('searchList').innerHTML = '<div class="empty">Загружаю твою музыку из VK…</div>';
    let items = [];
    try{ const res = await F.remoteMusicMyTracks(300, 0); items = res.items || []; }catch(e){ console.warn('myTracks', e); }
    if(!items.length){
      try{ const r2 = await F.remoteMusicRecommendations(80); items = r2.items || []; }catch(e){ console.warn('recs', e); }
    }
    searchResults = items;
    renderSearchResults(items);
    if(items.length){
      toast('VK подключён · загружено треков: ' + items.length);
      try{ await M.playTrack(items[0], items); showTab('player'); }
      catch(e){ console.warn('autoplay', e); showTab('search'); }
    } else {
      toast('VK подключён, но треки не найдены');
    }
  }

  async function doLogin(){
    const btn = $('btnVk');
    btn.disabled = true;
    const prev = $('btnVkLabel').textContent;
    $('btnVkLabel').textContent = 'Открываю VK…';
    try{
      const r = await F.loginVK();
      if(r && r.ok){
        await refreshVkStatus();
        const v = await (F.verifyVK ? F.verifyVK() : {ok:true});
        if(v && v.ok){ toast('VK подключён ✓'); await autoLoadMusic(); }
        else { toast(v && v.error ? ('⚠ '+v.error) : 'VK подключён'); await autoLoadMusic(); }
      }
      else if(r && r.error) toast(r.error);
      await refreshVkStatus();
    }catch(e){ toast(e.message||String(e)); }
    $('btnVkLabel').textContent = prev;
    await refreshVkStatus();
    btn.disabled = false;
  }
  $('btnVk').addEventListener('click', doLogin);
  $('btnVk2').addEventListener('click', doLogin);

  $('btnSaveToken').addEventListener('click', async ()=>{
    const token = $('tokenInput').value.trim();
    if(!token) return toast('Вставь токен');
    const r = await F.setVKCredentials(token, '');
    if(r && r.ok===false) return toast(r.error||'Не удалось сохранить токен');
    $('tokenInput').value = '';
    await refreshVkStatus();
    const v = await (F.verifyVK ? F.verifyVK() : {ok:true});
    toast(v && v.ok ? 'Токен сохранён ✓' : (v && v.error ? ('⚠ '+v.error) : 'Токен сохранён'));
  });
  $('btnLogout').addEventListener('click', async ()=>{
    await F.setVKCredentials('', '');
    await refreshVkStatus();
    toast('VK отключён');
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
      g.style.background = 'linear-gradient(135deg, color-mix(in srgb,var(--a1) 60%, transparent), color-mix(in srgb,var(--a2) 40%, transparent))';
      g.style.opacity = '.55';
    }

    const playing = isPlaying(st);
    $('playIcon').textContent = playing ? '⏸' : '▶';
    $('btnPlay').classList.toggle('is-playing', playing);
    $('btnShuffle').classList.toggle('active', !!st.shuffle);
    $('btnRepeat').classList.toggle('active', !!st.repeat && st.repeat!=='off');
    $('repeatIcon').textContent = st.repeat==='one' ? '1' : '';
    $('speedLabel').textContent = (st.speed||1)+'x';
    const sp=$('speedSelect'); if(sp) sp.value = String(st.speed||1);

    const volPct = Math.round((st.volume ?? 0.85)*100);
    const vol=$('vol'); if(vol && document.activeElement!==vol) vol.value = volPct;
    const vol2=$('volSet'); if(vol2 && document.activeElement!==vol2) vol2.value = volPct;

    const posMs = st.positionMs||0, durMs = st.durationMs||0;
    $('timeCur').textContent = fmtMs(posMs);
    $('timeDur').textContent = fmtMs(durMs);
    const seek = $('seek');
    if(!seek._dragging){
      seek.value = durMs>0 ? Math.round((posMs/durMs)*1000) : 0;
      seek.style.setProperty('--seek-pct', (durMs>0 ? (posMs/durMs)*100 : 0) + '%');
    }

    $('btnWave').classList.toggle('active', !!st.wave);

    const q = st.currentQueue || [];
    $('queueMeta').textContent = q.length + ' треков';
    renderHeart();
  }

  /* ================= lyrics ================= */
  function renderLyrics(st){
    const l = st.lyrics || {};
    const track = st.currentTrack;
    const lines = l.syncedLines || [];
    const plain = l.plainLines || [];
    const posMs = st.positionMs||0;
    const box = $('lyricsLine');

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
  $('vol').addEventListener('input', e=>applyVolume(Number(e.target.value)/100));
  const volSet=$('volSet'); if(volSet) volSet.addEventListener('input', e=>applyVolume(Number(e.target.value)/100));

  const seek = $('seek');
  seek.addEventListener('pointerdown', ()=>{ seek._dragging=true; });
  seek.addEventListener('pointerup', ()=>{ seek._dragging=false; M.seekPercent(Number(seek.value)/1000); });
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

  /* ================= search ================= */
  async function doSearch(){
    const q = $('searchInput').value.trim();
    if(!q) return;
    $('searchList').innerHTML = '<div class="empty">Ищу…</div>';
    try{
      const res = await F.remoteMusicSearch(q, 'vk', 50, 0);
      searchResults = res.items || [];
      renderSearchResults(searchResults);
    }catch(e){ $('searchList').innerHTML = '<div class="empty">'+esc(e.message||String(e))+'</div>'; }
  }
  $('btnSearch').addEventListener('click', doSearch);
  $('searchInput').addEventListener('keydown', e=>{ if(e.key==='Enter') doSearch(); });

  async function loadList(kind, fn, label){
    $('searchList').innerHTML = '<div class="empty">'+label+'</div>';
    try{
      const res = await fn();
      searchResults = res.items || [];
      renderSearchResults(searchResults);
    }catch(e){ $('searchList').innerHTML = '<div class="empty">'+esc(e.message||String(e))+'</div>'; }
  }
  $('btnMyTracks').addEventListener('click', ()=>loadList('my', ()=>F.remoteMusicMyTracks(200,0), 'Загружаю мои треки…'));
  $('btnRecs').addEventListener('click', ()=>loadList('rec', ()=>F.remoteMusicRecommendations(60), 'Загружаю рекомендации…'));
  $('btnFav').addEventListener('click', ()=>{
    searchResults = favs.slice();
    renderSearchResults(searchResults);
    if(!favs.length) toast('В избранном пока пусто');
  });

  function renderSearchResults(items){
    const host = $('searchList');
    if(!items || !items.length){ host.innerHTML = '<div class="empty">Ничего не найдено</div>'; return; }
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
        '<div class="row" data-pl="'+esc(p.id)+'">'+
          '<div class="r-cover">≡</div>'+
          '<div class="r-meta"><div class="r-title">'+esc(p.name)+'</div>'+
          '<div class="r-sub">'+((p.tracks||[]).length)+' треков</div></div>'+
          '<button class="r-btn" data-pldel="'+esc(p.id)+'" title="Удалить">✕</button>'+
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
          if(!confirm('Удалить плейлист?')) return;
          await M.deletePlaylist(btn.getAttribute('data-pldel'));
          renderPlaylists(); renderQueue();
        });
      });
    }catch(e){ console.warn(e); }
    renderQueue();
  }

  async function renderQueue(){
    const st = M.getState();
    const q = st.currentQueue || [];
    const curId = (st.currentTrack||{}).id;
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
    const name = prompt('Название плейлиста', 'Новый плейлист');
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
    $('eqToggle').textContent = eq.enabled ? 'Вкл' : 'Выкл';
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

  /* ================= themes ================= */
  const THEME_KEY = 'fm3-theme';
  function applyTheme(name){
    const n = ['aurora','ember','mint'].includes(name) ? name : 'aurora';
    document.documentElement.setAttribute('data-theme', n);
    document.querySelectorAll('.theme-dot').forEach(b=>b.classList.toggle('active', b.dataset.theme===n));
    try{ localStorage.setItem(THEME_KEY, n); }catch{}
  }
  document.querySelectorAll('.theme-dot').forEach(b=>b.addEventListener('click', ()=>applyTheme(b.dataset.theme)));

  /* ================= state wiring ================= */
  M.onState(()=>{ syncAll(); if(activeTab==='playlists') renderQueue(); if(activeTab==='search'){} });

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
    if(activeTab==='player') renderLyrics(st);
  }, 500);

  function startLyricLoop(){
    const tick = ()=>{
      try{
        const st = M.getState();
        if(st && st.playbackStatus==='Playing' && activeTab==='player') renderLyrics(st);
      }catch{}
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  async function init(){
    applyTheme((function(){ try{ return localStorage.getItem(THEME_KEY)||'aurora'; }catch{ return 'aurora'; } })());
    await refreshVkStatus();
    try{ await M.init(); }catch(e){ console.warn(e); }
    syncAll();
    renderPlaylists();
    startLyricLoop();
    setTimeout(()=>{ if(document.documentElement.getAttribute('data-build')!=='6') toast('⚠ Не совпадает сборка интерфейса'); }, 800);
  }
  init().catch(e=>{ console.error(e); toast('Ошибка запуска: '+(e.message||e)); });
})();
