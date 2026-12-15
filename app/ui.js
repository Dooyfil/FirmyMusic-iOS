'use strict';
(function(){
  const $ = (id)=>document.getElementById(id);
  const M = window.FirmyMusic;
  const F = window.firmy;

  const screens = ['player','search','playlists','settings'];
  let activeTab='player';
  let searchResults=[];
  let lyricsTick=null;

  function showTab(name){
    activeTab=name;
    screens.forEach(sc=>{
      const el=$('screen-'+sc);
      const was=el.classList.contains('active');
      el.classList.toggle('active', sc===name);
      if(!was && sc===name){ el.style.animation='none'; void el.offsetHeight; el.style.animation=''; }
      document.querySelector('.tab[data-tab="'+sc+'"]').classList.toggle('active', sc===name);
    });
    const idx=screens.indexOf(name);
    const ind=$('tabIndicator');
    if(ind && idx>=0) ind.style.transform = 'translateX(calc(' + idx + ' * (100% + 6px)))';
    if(name==='playlists') renderPlaylists();
  }
  document.querySelectorAll('.tab[data-tab]').forEach(btn=>btn.addEventListener('click', ()=>showTab(btn.dataset.tab)));

  function fmtTime(sec){ return M.fmtTime(sec); }
  function esc(s){ return String(s??'').replace(/[&<>"']/g, m=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m])); }

  // ---- VK status ----
  async function refreshVkStatus(){
    const st = await F.getVKStatus();
    const txt = st.connected ? `VK подключён${st.userId ? ' · id'+st.userId : ''}` : 'VK не подключён';
    $('vkStatusText').textContent = txt;
    $('vkStatusFull').textContent = st.connected ? `Подключён (id: ${st.userId||'—'})` : 'Не подключён';
    $('btnVkLabel').textContent = st.connected ? 'VK ✓' : 'Войти через VK';
    $('btnVk2Label').textContent = st.connected ? 'Переподключить' : 'Войти через VK';
    $('btnVk').classList.toggle('connected', !!st.connected);
  }

  // Загружаем всю музыку из VK сразу после входа
  async function autoLoadMusic(){
    showTab('search');
    $('searchList').innerHTML = `<div class="empty">Загружаю твою музыку из VK…</div>`;
    let items = [];
    try{ const res = await F.remoteMusicMyTracks(300, 0); items = res.items || []; }catch(e){ console.warn('myTracks', e); }
    if(!items.length){
      try{ const r2 = await F.remoteMusicRecommendations(80); items = r2.items || []; }catch(e){ console.warn('recs', e); }
    }
    searchResults = items;
    renderSearchResults(items);
    if(items.length){
      toast(`VK подключён · загружено треков: ${items.length}`);
      try{ await M.playTrack(items[0], items); showTab('player'); }
      catch(e){ console.warn('autoplay', e); showTab('search'); }
    } else {
      toast('VK подключён, но треки не найдены');
      showTab('search');
    }
  }

  async function doLogin(){
    const btn=$('btnVk');
    btn.disabled=true;
    const prevLabel=$('btnVkLabel').textContent;
    $('btnVkLabel').textContent='Открываю VK…';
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
    $('btnVkLabel').textContent = prevLabel;
    await refreshVkStatus();
    btn.disabled=false;
  }
  $('btnVk').addEventListener('click', doLogin);
  $('btnVk2').addEventListener('click', doLogin);
  $('btnSaveToken').addEventListener('click', async ()=>{
    const token=$('tokenInput').value.trim();
    if(!token) return toast('Вставь токен');
    const r = await F.setVKCredentials(token, '');
    if(r && r.ok===false) return toast(r.error||'Не удалось сохранить токен');
    $('tokenInput').value='';
    await refreshVkStatus();
    const v = await (F.verifyVK ? F.verifyVK() : {ok:true});
    if(v && v.ok) toast('Токен сохранён ✓');
    else toast(v && v.error ? ('⚠ '+v.error) : 'Токен сохранён');
  });
  $('btnLogout').addEventListener('click', async ()=>{
    await F.setVKCredentials('', '');
    await refreshVkStatus();
    toast('VK отключён');
  });
  if(F.onSettingsChanged) F.onSettingsChanged(()=>{ refreshVkStatus(); });

  // ---- Now playing render ----
  function renderNowPlaying(st){
    const t = st.track;
    const _newTitle = t?.title || 'Ничего не играет';
    if($('nowTitle').textContent !== _newTitle){ const c=$('nowCover'); c.style.animation='none'; void c.offsetHeight; c.style.animation=''; }
    $('nowTitle').textContent = _newTitle;
    $('nowArtist').textContent = t?.artist || 'Выбери трек или включи «Мою волну»';
    const cover = t?.cover || t?.artwork || null;
    const cov = $('nowCover');
    if(cover){
      cov.innerHTML = `<img src="${esc(cover)}" alt="">`;
      $('nowGlow').style.background = `url('${String(cover).replace(/'/g,"\\'")}') center/cover no-repeat`;
      $('nowGlow').style.opacity = '.75';
    } else {
      cov.innerHTML = `<div class="cover-fallback">♪</div>`;
      $('nowGlow').style.background = 'linear-gradient(135deg,rgba(143,211,255,.35),rgba(255,216,74,.25))';
      $('nowGlow').style.opacity = '.45';
    }
    $('playIcon').textContent = st.playing ? '⏸' : '▶';
    $('btnPlay').classList.toggle('is-playing', !!st.playing);
    $('btnShuffle').classList.toggle('active', !!st.shuffle);
    $('btnRepeat').classList.toggle('active', st.repeat && st.repeat!=='off');
    $('repeatIcon').textContent = st.repeat==='one' ? '↻1' : '↻';
    $('speedLabel').textContent = (st.speed||1)+'x';
    $('speedSelect').value = String(st.speed||1);
    $('vol').value = Math.round((st.volume ?? 0.85)*100);
    const cur = st.currentTime||0;
    const dur = st.duration||0;
    $('timeCur').textContent = fmtTime(cur);
    $('timeDur').textContent = fmtTime(dur);
    const seek = $('seek');
    if(!seek._dragging) seek.value = dur>0 ? Math.round((cur/dur)*1000) : 0;
    const pct = dur>0 ? (cur/dur)*100 : 0;
    seek.style.setProperty('--seek-pct', pct + '%');

    // wave button state
    $('btnWave').classList.toggle('active', !!st.waveMode);

    // queue meta
    $('queueMeta').textContent = `${(st.queue||[]).length} треков`;
    $('queueTitle').textContent = 'Очередь';
  }

  function renderLyrics(){
    const st = M.getState();
    const l = st.lyrics || {};
    const cur = M.currentLyric ? M.currentLyric() : null;
    const lines = l.syncedLines || [];
    let idx = -1;
    if(cur && lines.length){
      idx = lines.findIndex(x=>x===cur);
      if(idx<0) idx = M.currentLyricIndex ? M.currentLyricIndex() : -1;
    }
    if(!st.track){
      $('lyricsStatus').textContent = '—';
      $('lyricsLine').textContent = 'Включи трек, чтобы увидеть текст';
      $('lyricsNext').textContent = '';
      return;
    }
    if(l.loading){ $('lyricsStatus').textContent='ищу...'; $('lyricsLine').textContent='Ищу текст...'; $('lyricsNext').textContent=''; return; }
    if(l.transcribing){ $('lyricsStatus').textContent='слушаю...'; }
    else if(l.found && lines.length) $('lyricsStatus').textContent = 'синхронно';
    else if(l.found && (l.plainLines||[]).length) $('lyricsStatus').textContent = 'текст';
    else $('lyricsStatus').textContent = 'нет текста';

    if(lines.length && cur){
      const t = cur.text || '';
      const now = st.currentTime||0;
      const start = Number(cur.time||0);
      const end = Number(cur.end || (start+4));
      const prog = Math.max(0, Math.min(1, (now-start)/Math.max(0.2, end-start)));
      window.FirmyKaraoke.render($('lyricsLine'), t, prog);
      const next = lines[idx+1];
      $('lyricsNext').textContent = next ? next.text : '';
    } else if((l.plainLines||[]).length){
      $('lyricsLine').textContent = l.plainLines.slice(0,2).join('\n');
      $('lyricsNext').textContent = (l.plainLines[2]||'');
    } else {
      $('lyricsLine').textContent = st.playing ? 'Текст не найден' : 'Нет текста';
      $('lyricsNext').textContent = '';
    }
  }

  function syncAll(){
    const st = M.getState();
    renderNowPlaying(st);
    renderLyrics();
    if(window.FirmyMobileBridge) window.FirmyMobileBridge.syncMediaSession(st);
  }

  // ---- Controls ----
  $('btnPlay').addEventListener('click', ()=>M.toggle());
  $('btnNext').addEventListener('click', ()=>M.next());
  $('btnPrev').addEventListener('click', ()=>M.previous());
  $('btnShuffle').addEventListener('click', ()=>M.setShuffle(!M.getState().shuffle));
  $('btnRepeat').addEventListener('click', ()=>{
    const order=['off','all','one'];
    const cur=M.getState().repeat||'off';
    M.setRepeat(order[(order.indexOf(cur)+1)%order.length]);
  });
  $('btnSpeed').addEventListener('click', ()=>{
    const steps=[0.75,1,1.25,1.5,2];
    const cur=M.getState().speed||1;
    const next=steps[(steps.indexOf(cur)+1)%steps.length] || 1;
    M.setSpeed(next);
  });
  $('speedSelect').addEventListener('change', e=>M.setSpeed(Number(e.target.value)||1));
  $('vol').addEventListener('input', e=>M.setVolume(Number(e.target.value)/100));

  const seek = $('seek');
  seek.addEventListener('pointerdown', ()=>seek._dragging=true);
  seek.addEventListener('pointerup', ()=>{ seek._dragging=false; M.seekPercent(Number(seek.value)/1000); });
  seek.addEventListener('change', ()=>{ seek._dragging=false; M.seekPercent(Number(seek.value)/1000); });

  // ---- Wave ----
  $('btnWave').addEventListener('click', async ()=>{
    try{
      if(M.getState().waveMode) M.stopWave();
      else await M.startWave();
      syncAll();
    }catch(e){ toast(e.message||String(e)); }
  });

  // ---- Search ----
  async function doSearch(){
    const q=$('searchInput').value.trim();
    if(!q) return;
    $('searchList').innerHTML = `<div class="empty">Ищу...</div>`;
    try{
      const res = await F.remoteMusicSearch(q, 'vk', 50, 0);
      searchResults = res.items || [];
      renderSearchResults(searchResults);
    }catch(e){ $('searchList').innerHTML = `<div class="empty">${esc(e.message||String(e))}</div>`; }
  }
  $('btnSearch').addEventListener('click', doSearch);
  $('searchInput').addEventListener('keydown', e=>{ if(e.key==='Enter') doSearch(); });

  $('btnMyTracks').addEventListener('click', async ()=>{
    $('searchList').innerHTML = `<div class="empty">Загружаю мои треки...</div>`;
    try{
      const res = await F.remoteMusicMyTracks(200,0);
      searchResults = res.items||[];
      renderSearchResults(searchResults);
    }catch(e){ $('searchList').innerHTML = `<div class="empty">${esc(e.message||String(e))}</div>`; }
  });
  $('btnRecs').addEventListener('click', async ()=>{
    $('searchList').innerHTML = `<div class="empty">Загружаю рекомендации...</div>`;
    try{
      const res = await F.remoteMusicRecommendations(60);
      searchResults = res.items||[];
      renderSearchResults(searchResults);
    }catch(e){ $('searchList').innerHTML = `<div class="empty">${esc(e.message||String(e))}</div>`; }
  });

  function renderSearchResults(items){
    if(!items.length){ $('searchList').innerHTML = `<div class="empty">Ничего не найдено</div>`; return; }
    $('searchList').innerHTML = items.map((t,i)=>{
      const cover = t.cover ? `<img src="${esc(t.cover)}" alt="">` : '♪';
      return `<div class="track" data-si="${i}">
        <div class="t-cover">${cover}</div>
        <div class="t-meta"><div class="t-title">${esc(t.title||'Без названия')}</div><div class="t-artist">${esc(t.artist||'')}</div></div>
        <div class="t-dur">${fmtTime(t.duration||0)}</div>
        <button class="t-btn" data-add="${i}" title="В плейлист">＋</button>
      </div>`;
    }).join('');
    $('searchList').querySelectorAll('[data-si]').forEach(el=>{
      el.addEventListener('click', async (e)=>{
        if(e.target && e.target.closest('[data-add]')) return;
        const i=Number(el.getAttribute('data-si'));
        const track = searchResults[i];
        if(!track) return;
        // add all results to queue context and play selected
        await M.playTrack(track, searchResults);
        showTab('player');
      });
    });
    $('searchList').querySelectorAll('[data-add]').forEach(btn=>{
      btn.addEventListener('click', async (e)=>{
        e.stopPropagation();
        const i=Number(btn.getAttribute('data-add'));
        const track=searchResults[i]; if(!track) return;
        const pls=await M.listPlaylists();
        const target=pls[0];
        if(target){ await M.addTracksToCurrent([track]); toast('Добавлено в плейлист'); }
      });
    });
  }

  // ---- Playlists / Queue ----
  async function renderPlaylists(){
    const pls = await M.listPlaylists();
    $('plCount').textContent = `${pls.length} плейлист(ов)`;
    $('plList').innerHTML = pls.map(p=>`
      <div class="track" data-pl="${esc(p.id)}">
        <div class="t-cover">≡</div>
        <div class="t-meta"><div class="t-title">${esc(p.name)}</div><div class="t-artist">${(p.tracks||[]).length} треков</div></div>
        <button class="t-btn" data-pldel="${esc(p.id)}" title="Удалить">✕</button>
      </div>
    `).join('') || `<div class="empty">Нет плейлистов</div>`;
    $('plList').querySelectorAll('[data-pl]').forEach(el=>{
      el.addEventListener('click', async (e)=>{
        if(e.target && e.target.closest('[data-pldel]')) return;
        const id=el.getAttribute('data-pl');
        await M.setPlaylist(id);
        renderQueue();
        toast('Плейлист выбран');
      });
    });
    $('plList').querySelectorAll('[data-pldel]').forEach(btn=>{
      btn.addEventListener('click', async (e)=>{
        e.stopPropagation();
        const id=btn.getAttribute('data-pldel');
        if(!confirm('Удалить плейлист?')) return;
        await M.deletePlaylist(id);
        renderPlaylists(); renderQueue();
      });
    });
    renderQueue();
  }

  async function renderQueue(){
    const st=M.getState();
    const q=st.queue || st.tracks || [];
    const curId = st.track?.id;
    if(!q.length){ $('queueList').innerHTML = `<div class="empty">Очередь пуста. Добавь треки из поиска или файлом.</div>`; return; }
    $('queueList').innerHTML = q.slice(0,200).map((t,i)=>{
      const cover = t.cover ? `<img src="${esc(t.cover)}" alt="">` : '♪';
      const playing = t.id===curId;
      return `<div class="track ${playing?'playing':''}" data-qi="${i}">
        <div class="t-cover">${cover}</div>
        <div class="t-meta"><div class="t-title">${esc(t.title||'Без названия')}</div><div class="t-artist">${esc(t.artist||'')}</div></div>
        <div class="t-dur">${fmtTime(t.duration||0)}</div>
        <button class="t-btn" data-qdel="${i}" title="Убрать">✕</button>
      </div>`;
    }).join('');
    $('queueList').querySelectorAll('[data-qi]').forEach(el=>{
      el.addEventListener('click', async (e)=>{
        if(e.target && e.target.closest('[data-qdel]')) return;
        const i=Number(el.getAttribute('data-qi'));
        await M.playAt(i);
        showTab('player');
      });
    });
    $('queueList').querySelectorAll('[data-qdel]').forEach(btn=>{
      btn.addEventListener('click', async (e)=>{
        e.stopPropagation();
        const i=Number(btn.getAttribute('data-qdel'));
        const st=M.getState(); const q=st.queue||st.tracks||[]; const t=q[i];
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
    try{ await M.addFiles(); renderQueue(); toast('Файлы добавлены'); }catch(e){ toast(e.message||String(e)); }
  });
  $('btnAddUrl').addEventListener('click', async ()=>{
    const url=$('urlInput').value.trim(); if(!url) return;
    try{ await M.addUrl(url); $('urlInput').value=''; renderQueue(); toast('Добавлено'); }catch(e){ toast(e.message||String(e)); }
  });

  // ---- EQ modal (6 bands like desktop) ----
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
  function eqUiGainsFromState(eq){
    const bands=(eq&&eq.bands)||[];
    function nearestGain(hz){
      let best=null, bestD=Infinity;
      for(const b of bands){ const f=Number(b.frequency||b.freq||0); const d=Math.abs(Math.log((f||1))-Math.log(hz)); if(d<bestD){bestD=d; best=b;} }
      return Number(best?.gain||0);
    }
    return EQ_UI_BANDS.map(b=>nearestGain(b.hz));
  }
  function applyEqUiPreset(key){
    const p=EQ_UI_PRESETS[key]||EQ_UI_PRESETS.flat;
    const gains=p.gains;
    const st=M.getState(); const eq=st.eq||M.getEQ?.()||{};
    const src=((eq.bands)||[]).length ? (eq.bands||[]).map(b=>({...b})) : (M.EQ_FREQUENCIES||[]).map((f,i)=>({frequency:f,gain:0,q:1.41,type:'peaking',enabled:true,id:i}));
    const targets=EQ_UI_BANDS.map(x=>x.hz);
    for(let i=0;i<src.length;i++){
      const f=Number(src[i].frequency||0) || (M.EQ_FREQUENCIES?M.EQ_FREQUENCIES[i]:0) || 0;
      let bi=0,bd=Infinity; for(let j=0;j<targets.length;j++){const d=Math.abs(Math.log((f||1))-Math.log(targets[j])); if(d<bd){bd=d;bi=j;}}
      src[i]={...src[i], frequency:f||targets[bi], gain:Number(gains[bi]||0), enabled:true};
    }
    M.setEQ({enabled:true, preset:key, bands:src});
  }
  function setEqUiBand(index,gain){
    const st=M.getState(); const eq=st.eq||M.getEQ?.()||{};
    const src=((eq.bands)||[]).length ? (eq.bands||[]).map(b=>({...b})) : (M.EQ_FREQUENCIES||[]).map((f,i)=>({frequency:f,gain:0,q:1.41,type:'peaking',enabled:true,id:i}));
    const targets=EQ_UI_BANDS.map(x=>x.hz); const hz=targets[index]||1000;
    for(let i=0;i<src.length;i++){
      const f=Number(src[i].frequency||0) || (M.EQ_FREQUENCIES?M.EQ_FREQUENCIES[i]:0) || 0;
      let bi=0,bd=Infinity; for(let j=0;j<targets.length;j++){const d=Math.abs(Math.log((f||1))-Math.log(targets[j])); if(d<bd){bd=d;bi=j;}}
      if(bi===index){ src[i]={...src[i], frequency:f||hz, gain:Number(gain), enabled:true}; }
    }
    M.setEQ({enabled:true, preset:'custom', bands:src});
  }
  function renderEq(){
    const st=M.getState(); const eq=(st&&st.eq)||{};
    const gains=eqUiGainsFromState(eq);
    $('eqToggle').classList.toggle('on', !!eq.enabled);
    $('eqToggle').textContent = eq.enabled ? 'Вкл' : 'Выкл';
    $('eqPresets').innerHTML = Object.keys(EQ_UI_PRESETS).map(k=>`<button class="eq-preset ${(eq.preset||'flat')===k?'active':''}" data-eqp="${k}">${EQ_UI_PRESETS[k].name}</button>`).join('');
    $('eqGraph').innerHTML = EQ_UI_BANDS.map((b,i)=>{ const g=Number(gains[i]||0); const h=Math.max(6, Math.round(((g+12)/24)*100)); return `
      <div class="eq-col">
        <div class="eq-val">${g>0?'+':''}${g.toFixed(0)} дБ</div>
        <div class="eq-bar-wrap"><div class="eq-bar" style="height:${h}%"></div></div>
        <input class="eq-slider" data-eqb="${i}" type="range" min="-12" max="12" step="1" value="${g}">
        <div class="eq-freq">${b.label}</div>
      </div>`; }).join('');
    const name = (EQ_UI_PRESETS[eq.preset]&&EQ_UI_PRESETS[eq.preset].name) || (eq.preset==='custom'?'Свой':'Свой');
    $('eqPresetName').textContent = name;

    $('eqPresets').querySelectorAll('[data-eqp]').forEach(btn=>btn.addEventListener('click', ()=>{ applyEqUiPreset(btn.getAttribute('data-eqp')); renderEq(); }));
    $('eqGraph').querySelectorAll('[data-eqb]').forEach(inp=>inp.addEventListener('input', ()=>{
      const idx=Number(inp.getAttribute('data-eqb')); const val=Number(inp.value);
      setEqUiBand(idx,val);
      const col=inp.closest('.eq-col');
      if(col){ col.querySelector('.eq-val').textContent=(val>0?'+':'')+val.toFixed(0)+' дБ'; col.querySelector('.eq-bar').style.height=Math.max(6, Math.round(((val+12)/24)*100))+'%'; }
      $('eqPresetName').textContent='Свой';
      $('eqPresets').querySelectorAll('[data-eqp]').forEach(b=>b.classList.remove('active'));
    }));
  }
  function openEq(){ $('eqBackdrop').style.display='flex'; renderEq(); }
  function closeEq(){ $('eqBackdrop').style.display='none'; }
  $('btnEq').addEventListener('click', openEq);
  $('eqClose').addEventListener('click', closeEq);
  $('eqBackdrop').addEventListener('click', (e)=>{ if(e.target===$('eqBackdrop')) closeEq(); });
  $('eqToggle').addEventListener('click', ()=>{ const on=!M.getEQ().enabled; M.setEQ({enabled:on}); renderEq(); });
  $('eqReset').addEventListener('click', ()=>{ applyEqUiPreset('flat'); renderEq(); });

  // ---- Toast ----
  let toastTimer=null;
  function toast(msg){
    let el=document.getElementById('toast');
    if(!el){ el=document.createElement('div'); el.id='toast'; el.style.cssText='position:fixed;left:50%;bottom:92px;transform:translateX(-50%);background:rgba(30,32,40,.96);color:#fff;padding:10px 14px;border-radius:14px;font-size:13px;z-index:100;max-width:80vw;text-align:center;border:1px solid rgba(255,255,255,.08);box-shadow:0 10px 30px rgba(0,0,0,.35);opacity:0;transition:opacity .2s'; document.body.appendChild(el); }
    el.textContent=msg; el.style.opacity='1'; clearTimeout(toastTimer); toastTimer=setTimeout(()=>{ el.style.opacity='0'; }, 1800);
  }
  window.toast=toast;

  // ---- State wiring ----
  M.onState(()=>{ syncAll(); if(activeTab==='playlists') renderQueue(); });
  // smooth lyric tick
  function startLyricLoop(){
    const tick=()=>{
      try{
        const st=M.getState();
        if(st && st.playing && activeTab==='player') renderLyrics();
      }catch{}
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  async function init(){
    await refreshVkStatus();
    try{ await M.init(); }catch(e){ console.warn(e); }
    syncAll();
    renderPlaylists();
    startLyricLoop();
  }
  init().catch(e=>{ console.error(e); toast('Ошибка запуска: '+(e.message||e)); });
})();