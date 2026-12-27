'use strict';
// Mobile bridge: provides window.firmy API for the FirmyPower player on iOS/WebView.
(function(){
  const LS_SETTINGS='firmy_mobile_settings_v1';
  const LS_PLAYLISTS='firmy_mobile_playlists_v1';
  const VK_API='https://api.vk.com/method';
  const VK_VER='5.131';
  // Журнал запросов к VK: последний результат каждого вызова виден в
  // «Диагностика» (Настройки) — без этого причина «треки не пришли»
  // оставалась невидимой (ошибки глотались console.warn).
  window.__fmNetLog=[];
  function netLog(entry){
    try{
      window.__fmNetLog.push(entry);
      if(window.__fmNetLog.length>12) window.__fmNetLog.shift();
    }catch{ /* noop */ }
  }
  const defaultSettings={
    vkAccessToken:'', vkUserId:'', vkAuthMethod:'',
    eqPreset:'flat', eqCustomGains:Array(32).fill(0), volume:1,
    musicSource:'vk', musicShuffle:false, musicRepeat:'off',
  };
  function _parseJSONMaybe(raw){
    try{ if(raw == null || raw === '') return undefined; return JSON.parse(raw); }catch{ return undefined; }
  }
  function loadJSON(key,fallback){
    let lsVal;
    let nsVal;
    try{ lsVal = _parseJSONMaybe(localStorage.getItem(key)); }catch{}
    try{
      const b = (window.__firmyNativeStore||{})[key];
      nsVal = _parseJSONMaybe(b);
    }catch{}
    // Если localStorage пустой/потерялся (частый случай после перезапуска WKWebView),
    // берём нативное зеркало (UserDefaults). Если в localStorage лежат "пустые" настройки
    // без токена, а в нативном зеркале токен есть — предпочитаем нативное (не даём токену
    // "слететь" из-за пустого localStorage).
    if(key === LS_SETTINGS){
      const lsTok = !!(lsVal && String(lsVal.vkAccessToken||'').trim());
      const nsTok = !!(nsVal && String(nsVal.vkAccessToken||'').trim());
      if(!lsTok && nsTok) return { ...defaultSettings, ...(lsVal&&typeof lsVal==='object'?lsVal:{}), ...nsVal, vkAccessToken: nsVal.vkAccessToken, vkUserId: nsVal.vkUserId || (lsVal&&lsVal.vkUserId) || '' };
      if(lsVal && typeof lsVal === 'object') return { ...defaultSettings, ...(nsVal&&typeof nsVal==='object'?nsVal:{}), ...lsVal, vkAccessToken: lsTok ? lsVal.vkAccessToken : ((nsVal && nsVal.vkAccessToken) || '') , vkUserId: (lsVal.vkUserId || (nsVal && nsVal.vkUserId) || '') };
      if(nsVal && typeof nsVal === 'object') return { ...defaultSettings, ...nsVal };
      return fallback;
    }
    // Плейлисты/треки: предпочитаем непустое значение; нативное зеркало важнее пустого localStorage.
    const lsArr = Array.isArray(lsVal) ? lsVal : null;
    const nsArr = Array.isArray(nsVal) ? nsVal : null;
    if(lsArr && lsArr.length) return lsVal;
    if(nsArr && nsArr.length) return nsVal;
    if(lsVal != null) return lsVal;
    if(nsVal != null) return nsVal;
    return fallback;
  }
  function saveJSON(key,val){
    const s=JSON.stringify(val);
    try{ localStorage.setItem(key,s); }catch{}
    try{ if(window.FirmyMobileNative&&window.FirmyMobileNative.storageSet) window.FirmyMobileNative.storageSet(key,s); }catch{}
    try{
      // Дублируем в window.__firmyNativeStore, чтобы в этой же сессии fallback был актуален.
      window.__firmyNativeStore = window.__firmyNativeStore || {};
      window.__firmyNativeStore[key] = s;
    }catch{}
  }
  let settings = { ...defaultSettings, ...loadJSON(LS_SETTINGS, {}) };
  // Self-heal: если токен/настройки пришли из нативного зеркала, но localStorage пустой
  // (или наоборот) — синхронизируем оба хранилища сразу, чтобы после перезапуска не слетало.
  try{ saveJSON(LS_SETTINGS, settings); }catch{}
  function saveSettings(){ saveJSON(LS_SETTINGS, settings); emit('settings-changed', settings); }

  const listeners = {};
  function on(name, cb){ (listeners[name]||(listeners[name]=new Set())).add(cb); return ()=>listeners[name]?.delete(cb); }
  function emit(name, payload){ (listeners[name]||[]).forEach(cb=>{ try{cb(payload);}catch{} }); }
  // simple event wiring for onSettingsChanged
  function onSettingsChanged(cb){ return on('settings-changed', cb); }
  function onMusicPlayerCommand(cb){ return on('musicPlayer:command', cb); }

  // ---- VK ----
  function vkParams(params={}){
    return new URLSearchParams({ access_token: settings.vkAccessToken||'', v: VK_VER, ...Object.fromEntries(Object.entries(params).map(([k,v])=>[k,String(v??'')])) }).toString();
  }
  function withTimeout(promise, ms, message){
    let t=null;
    const timeout = new Promise((_,rej)=>{ t=setTimeout(()=>rej(new Error(message||'Таймаут')), ms); });
    return Promise.race([promise, timeout]).finally(()=>{ clearTimeout(t); });
  }
  async function netFetchText(url, opts={}){
    const timeoutMs = Number(opts.timeout)||15000;
    // 1) НАТИВНЫЙ МОСТ — работает без CORS.
    //    Приложение отдаёт страницу через loadHTMLString(baseURL: file://),
    //    поэтому origin = «null» и прямой fetch на lrclib.net браузер
    //    отклоняет (CORS). Из-за этого текст песен И НЕ НАХОДИЛСЯ: оба
    //    запроса к LRCLIB молча падали в пустой catch. Мост делает тот же
    //    запрос из Swift (URLSession) — CORS ему не нужен.
    const native = window.FirmyMobileNative;
    if(native && typeof native.fetchJson === 'function'){
      let res = null;
      try{
        res = await withTimeout(native.fetchJson(url, {timeout: timeoutMs}), timeoutMs + 4000, 'Таймаут запроса');
      }catch{ res = null; }
      // Ответ получен (даже HTTP 404 — это тоже ответ: «трека нет») —
      // возвращаем его как есть и НЕ уходим в fetch.
      if(res && (res.ok || Number(res.status) > 0 || res.text)){
        return { ok: !!res.ok, status: Number(res.status)||0, text: res.text||'', error: res.error||'' };
      }
      if(res && res.error && !res.text) return { ok:false, status:0, text:'', error:res.error };
    }
    // 2) Запасной путь: обычный fetch (браузер / если мост недоступен).
    const ctrl = (typeof AbortController!=='undefined') ? new AbortController() : null;
    const t = ctrl ? setTimeout(()=>ctrl.abort(), timeoutMs) : null;
    try{
      const init = { headers: Object.assign({'Accept':'application/json, text/plain, */*'}, opts.headers||{}) };
      if(ctrl) init.signal = ctrl.signal;
      if(opts.method) init.method = opts.method;
      if(opts.body) init.body = opts.body;
      const r = await fetch(url, init);
      const text = await r.text();
      return { ok:r.ok, status:r.status, text };
    } catch(e){
      return { ok:false, status:0, text:'', error:String((e&&e.message)||e) };
    } finally { if(t) clearTimeout(t); }
  }
  async function vkFetchJson(url){
    // Журнал: метод, длительность, результат — видно в «Диагностике».
    const t0 = Date.now();
    const m = (String(url).match(/method\/([^?]+)/) || [])[1] || 'api';
    try{
      const r = await vkFetchJsonRaw(url);
      netLog({ m, ms: Date.now()-t0, ok: true, info: 'JSON получен' });
      return r;
    }catch(e){
      const msg = String((e && e.message) || e);
      netLog({ m, ms: Date.now()-t0, ok: false, info: msg });
      window.__firmyLastNetError = msg;
      throw e;
    }
  }

  async function vkFetchJsonRaw(url){
    // 1) Native bridge (no CORS) when running inside the iOS app — with timeout.
    const native = window.FirmyMobileNative;
    if(native && typeof native.fetchJson === 'function'){
      let res = null;
      try{
        res = await withTimeout(native.fetchJson(url, {timeout:15000}), 18000, 'Таймаут запроса к VK');
      }catch(e){
        window.__firmyLastNetError = String((e && e.message) || e);
      }
      if(res){
        const text = res.text || '';
        if(res.ok || (Number(res.status) > 0 && text)){
          if(!text) throw new Error('Пустой ответ VK' + (res.status ? ' (HTTP '+res.status+')' : ''));
          try{ return JSON.parse(text); }
          catch{ throw new Error('VK вернул не-JSON ответ (HTTP '+(res.status||'?')+'). Проверь токен.'); }
        }
        throw new Error(res.error || 'Нет связи с VK');
      }
      // native bridge failed → fall through to plain fetch
    }
    // 2) Fallback: plain fetch (may be blocked by CORS in a file:// page)
    try{
      const r = await netFetchText(url);
      if(!r.text) throw new Error('Пустой ответ VK (HTTP '+r.status+')');
      try{ return JSON.parse(r.text); }
      catch{ throw new Error('VK вернул не-JSON ответ (HTTP '+r.status+')'); }
    }catch(e){
      const bridge = window.__firmyLastNetError ? ' (мост: '+window.__firmyLastNetError+')' : '';
      throw new Error('Не удалось запросить VK: '+((e && e.message) || e)+bridge);
    }
  }

  // callback used by native Swift bridge
  window.__firmyResolveFetch = function(id, payload){
    const map = window.__firmyFetch || {};
    const entry = map[id];
    if(!entry) return;
    delete map[id];
    if(payload && payload.ok) entry.resolve(payload);
    else entry.reject(new Error((payload && payload.error) || 'Ошибка сети'));
  };

  // callback нативной части для лечения VK-токена (см. blessVk)
  window.__firmyResolveBless = function(id, payload){
    const map = window.__firmyBless || {};
    const fn = map[id];
    if(!fn) return;
    delete map[id];
    fn(payload || { ok:false, error:'Пустой ответ нативной части' });
  };

  // callback нативной части для входа по логину/паролю (vkPass)
  window.__firmyPassResolve = function(id, payload){
    const map = window.__firmyPass || {};
    const fn = map[id];
    if(!fn) return;
    delete map[id];
    fn(payload || { ok:false, error:'Пустой ответ нативной части' });
  };

  /* ==== ЛЕЧЕНИЕ ТОКЕНА VK ====
     VK закрыла audio.* для implicit-токенов (то, что даёт вход через
     oauth.vk.com/authorize): account.get работает, а audio.get/search/
     getRecommendations возвращают error 3 «Unknown method passed».
     Лечение: Google checkin → FCM-receipt → api.vk.com/method/auth.refreshToken.
     Нативная часть (ContentView.blessVkToken) делает сетевую работу, здесь —
     сохранение нового токена и ДОКАЗАТЕЛЬСТВО: audio.get обязан ответить. */
  function blessLog(line){
    window.__fmBlessLog = window.__fmBlessLog || [];
    window.__fmBlessLog.push(String(line));
    if(window.__fmBlessLog.length > 24) window.__fmBlessLog.shift();
  }
  let blessPromise = null;
  function blessVk(reason){
    if(blessPromise) return blessPromise;
    blessPromise = (async ()=>{
      const t0 = Date.now();
      const nat = window.FirmyMobileNative;
      if(!nat || typeof nat.vkBless !== 'function'){
        blessLog('✗ мост vkBless не найден — старая сборка');
        return { ok:false, error:'Эта сборка без лечения VK — обнови приложение' };
      }
      if(!settings.vkAccessToken) return { ok:false, error:'Нет токена VK' };
      blessLog('— лечение VK: ' + (reason || 'запуск'));
      let r;
      try{
        r = await withTimeout(nat.vkBless(settings.vkAccessToken), 45000, 'Лечение VK: таймаут 45 с');
      }catch(e){
        const m = String((e && e.message) || e);
        blessLog('✗ ' + m);
        window.__fmBlessStatus = m;
        return { ok:false, error:m };
      }
      (r && r.log ? r.log : []).forEach(blessLog);
      if(!r || !r.ok){
        const err = (r && (r.error || r.step)) || 'неизвестная ошибка';
        const step = (r && r.step) || '?';
        blessLog('✗ ' + err);
        window.__fmBlessStatus = 'шаг «' + step + '»: ' + err;
        return { ok:false, error:err, step:step };
      }
      if(r.token && r.token !== settings.vkAccessToken){
        settings.vkAccessToken = r.token;
        saveSettings();
        blessLog('✓ новый токен сохранён');
      }
      // Доказательство: без error 3 и с реальными треками.
      try{
        const q = new URLSearchParams({ access_token: settings.vkAccessToken, v: VK_VER, count: '1' });
        const data = await vkFetchJson(`${VK_API}/audio.get?${q}`);
        if(data && data.error){
          const msg = 'VK error ' + data.error.error_code + ': ' + (data.error.error_msg || '?');
          blessLog('✗ проверка audio.get: ' + msg);
          window.__fmBlessStatus = 'токен обновлён, но audio.get: ' + msg;
          return { ok:false, error:'audio.get всё ещё недоступен (' + msg + ')' };
        }
        const n = ((data && data.response && data.response.items) || []).length;
        const sec = ((Date.now() - t0) / 1000).toFixed(1);
        blessLog('✓ audio.get: OK, ' + n + ' треков · ' + sec + ' с');
        window.__fmBlessStatus = 'вылечено за ' + sec + ' с: audio.get отвечает, ' + n + ' треков';
        window.__fmBlessFixed = true;
        window.__fmBlessAttempts = 0; // успех — сбрасываем лимит попыток
        markAudioOk();
        return { ok:true, tracks:n };
      }catch(e){
        const m = String((e && e.message) || e);
        blessLog('✗ проверка audio.get: ' + m);
        window.__fmBlessStatus = 'ошибка проверки: ' + m;
        return { ok:false, error:m };
      }
    })().finally(()=>{ blessPromise = null; });
    return blessPromise;
  }

  /* отметка «аудио работает»: пока токен умеет audio.* — повторно не лечим;
     при error 3 отметка снимается и лечение запускается заново. */
  function markAudioOk(){
    window.__fmAudioOk = 1;
    try{ localStorage.setItem('fm_audio_ok','1'); }catch{}
  }
  function clearAudioOk(){
    window.__fmAudioOk = 0;
    try{ localStorage.removeItem('fm_audio_ok'); }catch{}
  }
  function isAudioOk(){
    if(window.__fmAudioOk) return true;
    try{ return localStorage.getItem('fm_audio_ok')==='1'; }catch{ return false; }
  }

  async function vkRequest(method, params={}){
    if(!settings.vkAccessToken){
      netLog({ m:method, ms:0, ok:false, info:'нет токена VK' });
      throw new Error('VK не подключён. Нажми «Войти в VK».');
    }
    const data = await vkFetchJson(`${VK_API}/${method}?${vkParams(params)}`);
    if(data?.error){
      const code=Number(data.error.error_code); const msg=data.error.error_msg||`VK error ${code}`;
      netLog({ m:method, ms:0, ok:false, info:'VK error '+code+': '+msg });
      // МЁРТВАЯ СЕССИЯ: VK отозвал токен (error 5) или аккаунт удалён/заблокирован.
      // Чистим состояние, чтобы UI честно показал «не подключён» и предложил
      // войти заново, а не притворялся подключённым с токеном-трупом (жалоба 4.7).
      if(code===5 || /deleted or banned|user authorization failed/i.test(msg)){
        invalidateVkSession(code + ': ' + msg);
        if(/deleted or banned/i.test(msg)){
          throw new Error('Аккаунт VK удалён или заблокирован — войди в VK заново другим аккаунтом.');
        }
        throw new Error('Сессия VK истекла — токен удалён. Нажми «Войти в VK».');
      }
      if(code===3 || /unknown method/i.test(msg)){
        // VK отдаёт audio.* ТОЛЬКО токенам прямого входа по паролю (Kate
        // grant_type=password). OAuth-токен (окно/Safari/вручную) — даже с
        // client_id Kate — получает error 3 «Unknown method passed», и лечение
        // (checkin → receipt → refreshToken) права audio НЕ возвращает:
        // раньше каждый запрос вешался на 4×45 с лечения и музыка «не
        // появлялась вообще» (жалоба 4.10). Теперь такому токену сразу
        // отвечаем коротко и по делу — без зависаний.
        clearAudioOk();
        if(settings.vkAuthMethod !== 'password'){
          window.__fmBlessAttempts = 4;
          window.__fmBlessStatus = 'лечение не запускалось: токен не от входа по паролю';
          throw new Error('Музыка VK доступна только через вход по логину и паролю — Настройки → «Войти по логину и паролю» (Способ №1). Этот токен (окно/Safari/вручную) VK к music не пускает, лечение не поможет. (' + msg + ')');
        }
        // Токен от входа по паролю: лечим максимум ОДИН раз — без вечных
        // зависаний; если и это не помогло, честно пишем причину.
        window.__fmBlessTried = 1;
        const now = Date.now();
        const attempts = window.__fmBlessAttempts || 0;
        const lastAt = window.__fmBlessLastAt || 0;
        if(attempts < 1 && (attempts === 0 || now - lastAt > 15000)){
          window.__fmBlessAttempts = attempts + 1;
          window.__fmBlessLastAt = now;
          const b = await blessVk('error 3 на ' + method);
          if(b && b.ok){
            await new Promise(r=>setTimeout(r, 1200));
            return vkRequest(method, params);
          }
          const hint = b && b.error ? ' Лечение не помогло: ' + b.error + '.' : '';
          const st = window.__fmBlessStatus ? ' (' + window.__fmBlessStatus + ').' : '';
          throw new Error(`Вход по паролю принят, но VK не даёт ${method}.${hint}${st} (${msg})`);
        }
        // попытки исчерпаны — в ошибке ОБЯЗАТЕЛЬНО последний статус лечения,
        // иначе причина «лечилось, но не помогло» невидима (жалоба 4.6)
        const st = window.__fmBlessStatus ? ' Лечение: ' + window.__fmBlessStatus + '.' : '';
        throw new Error(`Вход по паролю принят, но VK не даёт ${method}.${st} (${msg})`);
      }
      if(code===5) throw new Error('VK: токен недействителен или истёк. Войди в VK заново.');
      if(code===15||code===201) throw new Error('VK: нет доступа к аудио. Нужен токен с правами audio, offline.');
      if(code===361) throw new Error('VK запросил капчу (код 361) для ' + method + ' — подожди минуту и повтори.');
      throw new Error(msg);
    }
    if(/^audio\./.test(method)) markAudioOk();
    return data?.response;
  }

  /* Отзыв мёртвой сессии: токен удалён, UI через settings-changed обновится
     сам (шапка → «VK не подключён»), повторные запросы пойдут с чистым
     состоянием и понятной просьбой войти заново. */
  function invalidateVkSession(reason){
    if(!settings.vkAccessToken) return;
    settings.vkAccessToken = '';
    settings.vkUserId = '';
    settings.vkAuthMethod = '';
    saveSettings();
    clearAudioOk();
    window.__fmVkDead = 1;
    window.__fmBlessAttempts = 0;
    netLog({ m:'session', ms:0, ok:false, info:'токен отозван: ' + (reason||'') });
  }
  function vkArtwork(album={}){ const t=album.thumb||album.photo||{}; return t.photo_300||t.photo_600||t.photo_270||t.photo_135||album.thumb_image||null; }
  function normalizeVKTrack(item={}){
    const ownerId=item.owner_id ?? item.ownerId ?? 0;
    const id=item.id || item.audio_id || 0;
    return {
      id:`vk:${ownerId}_${id}`,
      ownerId, audioId:id,
      title:String(item.title||'Unknown').trim(),
      artist:String(item.artist||'VK').trim(),
      album:String(item.album?.title||item.album_title||'').trim(),
      duration:Number(item.duration||0),
      source:'vk',
      src:item.url||'',
      cover:vkArtwork(item.album||item),
      lyricsId:item.lyrics_id||item.lyricsId||0,
      originalSrc:item.url||'',
      raw:item,
    };
  }
  async function remoteMusicSearch(query, source='vk', limit=50, offset=0){
    source=String(source||'vk');
    if(source==='vk'){
      const res = await vkRequest('audio.search', { q:String(query||''), count:Math.min(100,Number(limit)||50), offset:Number(offset)||0, auto_complete:1, sort:2 });
      const items = (res?.items||res||[]).map(normalizeVKTrack).filter(t=>t.src||t.id);
      return { ok:true, source:'vk', items, total:Number(res?.count||items.length) };
    }
    return { ok:true, source, items:[], total:0, note:'На мобильной версии доступен поиск VK.' };
  }
  async function remoteMusicRecommendations(limit=50, targetAudio=''){
    try{
      const params={ count:Math.min(100,Number(limit)||50) };
      if(settings.vkUserId) params.user_id = settings.vkUserId;
      if(targetAudio) params.target_audio = String(targetAudio).replace(/^vk:/,'');
      const res = await vkRequest('audio.getRecommendations', params);
      const items = (res?.items||res||[]).map(normalizeVKTrack).filter(t=>t.src||t.id);
      return { ok:true, source:'vk', items };
    }catch(e){
      // fallback to popular/search
      const firstErr = String((e && e.message) || e);
      try{ return await remoteMusicSearch('топ', 'vk', limit, 0); }
      catch(e2){ return { ok:false, error: firstErr + ' / ' + ((e2 && e2.message) || e2), items:[] }; }
    }
  }
  async function remoteMusicMyTracks(limit=100, offset=0){
    const params={ count:Math.min(200,Number(limit)||100), offset:Number(offset)||0 };
    if(settings.vkUserId) params.owner_id = settings.vkUserId;
    const res = await vkRequest('audio.get', params);
    const items=(res?.items||res||[]).map(normalizeVKTrack);
    return { ok:true, source:'vk', items, total:Number(res?.count||items.length) };
  }
  async function remoteMusicPlaylists(){
    const params={ count:100 }; if(settings.vkUserId) params.owner_id=settings.vkUserId;
    const res = await vkRequest('audio.getPlaylists', params);
    return { ok:true, items:(res?.items||[]).map(p=>({ id:p.id, ownerId:p.owner_id, title:p.title, count:p.count, cover:vkArtwork(p) })) };
  }
  /* Треки конкретного VK-плейлиста: песни нужны ТОЛЬКО внутри плейлиста
     (просит пользователь) — в общую очередь сами по себе не попадают.
     VK отдаёт по 200 за запрос — добираем страницами до полного count. */
  async function remoteMusicPlaylistTracks(ownerId, albumId, limit=200, offset=0){
    const pageSize=Math.min(200, Number(limit)||200);
    const params={ count:pageSize, offset:Number(offset)||0, album_id:String(albumId) };
    if(ownerId!==undefined && ownerId!==null && ownerId!=='') params.owner_id=String(ownerId);
    const res = await vkRequest('audio.get', params);
    const items=(res?.items||res||[]).map(normalizeVKTrack);
    return { ok:true, source:'vk', items, total:Number(res?.count||items.length) };
  }
  /* Все треки плейлиста одной функцией: страницами, максимум 600 (лимит VK). */
  async function remoteMusicPlaylistAll(ownerId, albumId){
    let items=[], total=0, offset=0;
    for(let page=0; page<3; page++){
      const r = await remoteMusicPlaylistTracks(ownerId, albumId, 200, offset);
      items = items.concat(r.items||[]);
      total = r.total||items.length;
      if(!r.items || !r.items.length || items.length>=total || items.length>=600) break;
      offset = items.length;
    }
    return { ok:true, source:'vk', items, total };
  }

  /* ===== ДРУЗЬЯ (9.1): список друзей аккаунта + песни конкретного друга =====
     friends.get не требует audio.* — просит только право friends (у токена
     прямого входа по паролю оно есть). Песни друга — audio.get ТОЛЬКО по
     owner_id (без album_id), страницами, как у плейлиста: VK отдаёт по 200. */
  async function remoteMusicFriends(limit=500){
    const res = await vkRequest('friends.get', {
      count: Math.min(1000, Number(limit)||500),
      order: 'hints',
      fields: 'photo_100,photo_50,online,domain'
    });
    const items = (res?.items||res||[]).map(f=>({
      id: Number(f.id),
      name: ((f.first_name||'') + ' ' + (f.last_name||'')).trim() || ('id' + f.id),
      photo: f.photo_100 || f.photo_200 || f.photo_50 || null,
      online: !!f.online
    }));
    return { ok:true, items, total: Number(res?.count||items.length) };
  }
  async function remoteMusicFriendTracks(ownerId, offset=0){
    const params = { count:200, offset: Number(offset)||0, owner_id: String(ownerId) };
    const res = await vkRequest('audio.get', params);
    const items = (res?.items||res||[]).map(normalizeVKTrack);
    return { ok:true, source:'vk', items, total: Number(res?.count||items.length) };
  }
  async function remoteMusicFriendTracksAll(ownerId){
    let items=[], total=0, offset=0;
    for(let page=0; page<3; page++){
      const r = await remoteMusicFriendTracks(ownerId, offset);
      items = items.concat(r.items||[]);
      total = r.total||items.length;
      if(!r.items || !r.items.length || items.length>=total || items.length>=600) break;
      offset = items.length;
    }
    return { ok:true, source:'vk', items, total };
  }

  // ---- VK auth (token paste + oauth link) ----
  async function loginVK(){
    // On iOS wrapper we'll intercept the redirect; in browser show instructions.
    const authUrl = 'https://oauth.vk.com/authorize?client_id=2685278&display=mobile&redirect_uri=https://oauth.vk.com/blank.html&scope=audio,offline&response_type=token&v=5.131';
    if(window.FirmyMobileNative && window.FirmyMobileNative.openVKAuth){
      try{
        const p = window.FirmyMobileNative.openVKAuth(authUrl);
        const timeout = new Promise(res=>setTimeout(()=>res({ok:false, error:'Вход отменён (таймаут)'}), 300000));
        const r = await Promise.race([p, timeout]);
        if(r && r.ok && r.token){
          // VK может вернуть токен удалённого/заблокированного аккаунта
          // (старая сессия в веб-вью). Проверяем через account.get ДО доверия
          // и НИКОГДА не оставляем мёртвый токен «подключённым» (жалоба 4.7).
          try{
            const resp = await vkRequestTok(r.token, 'account.get', {count:1});
            const uid = (Array.isArray(resp) && resp[0]) ? String(resp[0].id) : '';
            settings.vkAuthMethod = 'oauth'; // implicit-токен: audio.* VK закрыла
            if(uid && uid !== String(settings.vkUserId||'')){ settings.vkUserId = uid; }
            saveSettings();
            return { ok:true, token:r.token, userId: uid || String(settings.vkUserId||'') };
          }catch(ev){
            const m = String((ev && ev.message) || ev);
            setVKCredentials('', ''); // мёртвый токен не оставляем
            if(/deleted or banned/i.test(m)){
              return { ok:false, error:'VK вернул токен удалённого/заблокированного аккаунта. Попробуй войти другим аккаунтом.' };
            }
            return { ok:false, error:'VK не принял вход: ' + m + '. Попробуй ещё раз или вставь токен вручную.' };
          }
        }
        return r || { ok:false, error:'Вход отменён' };
      }catch(e){ return {ok:false, error:e.message||String(e)}; }
    }
    // fallback: open and ask user to paste.
    // ВАЖНО: нативный prompt() в WKWebView не работает — используем стеклянную
    // модалку из ui.js (window.uiPrompt), если она есть; иначе обычный prompt (браузер).
    window.open(authUrl, '_blank');
    const ask = (opts) => (window.uiPrompt ? window.uiPrompt(opts)
      : Promise.resolve(prompt(opts.title, opts.value || '')));
    const token = await ask({ title:'Войди в VK, скопируй ссылку с access_token и вставь её сюда', placeholder:'access_token=…', ok:'Вставить' });
    if(!token) return { ok:false, error:'Токен не введён' };
    const userId = (await ask({ title:'user_id (необязательно)', placeholder:'user_id', ok:'OK' })) || '';
    settings.vkAccessToken = token.trim();
    settings.vkUserId = String(userId).trim();
    settings.vkAuthMethod = 'oauth';
    saveSettings();
    return { ok:true, token:settings.vkAccessToken, userId:settings.vkUserId };
  }
  function getVKStatus(){ return { connected:Boolean(settings.vkAccessToken), userId:settings.vkUserId||'' }; }

  /* ==== ВХОД ПО ЛОГИНУ/ПАРОЛЮ (Kate Mobile direct grant) ====
     VK с 2024 закрыла audio.* для OAuth-токенов: bless (checkin → receipt →
     auth.refreshToken) обновляет токен, но audio.get/search всё равно
     отвечает error 3 «Unknown method passed». Прямой grant_type=password
     с публичными ключами Kate Mobile (vkaudiotoken: supported_clients.KATE)
     — единственный путь, дающий токен с правами audio СРАЗУ.
     Здесь: мост → account.get (мёртвый аккаунт не оставляем) →
     audio.get как ГЛАВНОЕ доказательство → страховочный bless → сохранение. */
  async function loginVKPass(login, pass, code, captchaSid, captchaKey){
    login = String(login||'').trim();
    pass = String(pass||'');
    if(!login || !pass) return { ok:false, error:'Введи логин и пароль VK' };
    const nat = window.FirmyMobileNative;
    if(!nat || typeof nat.vkPasswordGrant !== 'function'){
      return { ok:false, error:'Эта сборка без входа по паролю — обнови приложение' };
    }
    netLog({ m:'auth.password', ms:0, ok:true, info:'вход по логину/паролю' });
    let r;
    try{
      r = await withTimeout(nat.vkPasswordGrant(login, pass, String(code||''),
                                                 String(captchaSid||''), String(captchaKey||'')),
                            45000, 'Вход по паролю: таймаут 45 с');
    }catch(e){
      const m = String((e && e.message) || e);
      netLog({ m:'auth.password', ms:0, ok:false, info:m });
      return { ok:false, error:m };
    }
    if(!r || !r.ok){
      const err = (r && r.error) || 'VK не принял вход';
      netLog({ m:'auth.password', ms:0, ok:false, info:err });
      if(r && r.needCode) return { ok:false, needCode:true, error:err };
      // Капча: VK прислала картинку — UI показывает её и повторяет вход
      // с captcha_sid + captcha_key (см. uiCaptcha в ui.js).
      if(r && r.needCaptcha){
        netLog({ m:'auth.password', ms:0, ok:false, info:'нужна капча' });
        return { ok:false, needCaptcha:true,
                 captchaSid:String(r.captchaSid||''), captchaImg:String(r.captchaImg||''),
                 error:err };
      }
      return { ok:false, error:err };
    }
    const token = String(r.token || '');
    if(token.length < 20) return { ok:false, error:'VK вернул подозрительный токен' };
    // 1) account.get — мёртвый/удалённый аккаунт не оставляем подключённым
    try{
      const resp = await vkRequestTok(token, 'account.get', {count:1});
      const uid = (Array.isArray(resp) && resp[0]) ? String(resp[0].id) : '';
      settings.vkAccessToken = token;
      settings.vkUserId = uid || String(r.userId || '');
      settings.vkAuthMethod = 'password'; // grant Kate — единственный путь к audio.*
      saveSettings();
      window.__fmVkDead = 0;
      clearAudioOk();
    }catch(e){
      return { ok:false, error:'Токен не прошёл проверку: ' + ((e && e.message) || e) };
    }
    // 2) audio.get — ГЛАВНОЕ доказательство: весь вход существует ради audio.*
    let audioOk = false, audioErr = '';
    try{
      const q = new URLSearchParams({ access_token: token, v: VK_VER, count: '1' });
      const data = await vkFetchJson(`${VK_API}/audio.get?${q}`);
      if(data && data.error){
        audioErr = 'VK error ' + data.error.error_code + ': ' + (data.error.error_msg || '?');
      } else { audioOk = true; }
    }catch(e){ audioErr = String((e && e.message) || e); }
    // 3) Если грант не дал audio — НЕ крутим bless: он права audio не
    // возвращает (см. vkRequest), а пользователь ждёт 45 с и всё равно
    // получает ту же ошибку. Честно сообщаем причину.
    if(!audioOk) clearAudioOk();
    const uid2 = settings.vkUserId || '';
    if(audioOk){
      markAudioOk();
      window.__fmBlessAttempts = 0;
      netLog({ m:'auth.password', ms:0, ok:true, info:'audio.get OK, id=' + uid2 });
      return { ok:true, userId:uid2, audioOk:true };
    }
    netLog({ m:'auth.password', ms:0, ok:false, info:'без audio: ' + audioErr });
    return { ok:true, userId:uid2, audioOk:false,
      warn:'Токен сохранён (id: '+(uid2||'?')+'), но VK не дал доступ к аудио: '+audioErr };
  }

  function extractVkToken(raw){
    const s=String(raw||'').trim();
    if(!s) return '';
    let m=s.match(/access_token=([A-Za-z0-9._-]{10,})/); if(m) return m[1];
    m=s.match(/"access_token"\s*:\s*"([A-Za-z0-9._-]{10,})"/); if(m) return m[1];
    try{ const i=s.indexOf('#'); if(i>=0){ const t=new URLSearchParams(s.slice(i+1)).get('access_token'); if(t) return t; } }catch{}
    try{ const t=new URLSearchParams(s).get('access_token'); if(t) return t; }catch{}
    const cut=s.split(/[&#?]/)[0].trim();
    if(/^[A-Za-z0-9._-]{20,}$/.test(cut)) return cut;
    return '';
  }
  function extractVkUserId(raw){
    const s=String(raw||'');
    let m=s.match(/user_id=(\d+)/); if(m) return m[1];
    m=s.match(/"user_id"\s*:\s*"(\d+)"/); if(m) return m[1];
    try{ const i=s.indexOf('#'); if(i>=0){ const t=new URLSearchParams(s.slice(i+1)).get('user_id'); if(t) return t; } }catch{}
    return '';
  }
  function setVKCredentials(token,userId){
    const raw=String(token||'').trim();
    if(!raw){ settings.vkAccessToken=''; settings.vkUserId=''; settings.vkAuthMethod=''; saveSettings(); return {ok:true, connected:false}; }
    const parsed=extractVkToken(raw);
    if(!parsed) return {ok:false, error:'Это не токен VK. Вставь ссылку с access_token целиком или сам токен.'};
    if(parsed.length<20) return {ok:false, error:'Токен слишком короткий — скопируй его полностью.'};
    settings.vkAccessToken=parsed;
    settings.vkUserId=String(userId||'').trim() || extractVkUserId(raw) || settings.vkUserId || '';
    settings.vkAuthMethod='token';
    saveSettings();
    return {ok:true, connected:true, token:parsed, userId:settings.vkUserId};
  }
  async function verifyVK(){
    if(!settings.vkAccessToken) return {ok:false, error:'VK не подключён'};
    try{
      // account.get — работает у любого валидного токена (в отличие от audio.get,
      // который VK может блокировать даже при рабочем аккаунте).
      const resp = await vkRequest('account.get', {count:1});
      const uid = Array.isArray(resp) && resp[0] ? resp[0].id : '';
      if(uid && !settings.vkUserId){ settings.vkUserId = String(uid); saveSettings(); }
      return {ok:true, userId:String(uid || settings.vkUserId || '')};
    }catch(e){ return {ok:false, error:e.message||String(e)}; }
  }

  // Проверка токена БЕЗ сохранения: сначала валидация через account.get,
  // и только потом запись в настройки — аккаунт не затирается мусором.
  async function vkRequestTok(token, method, params={}){
    const q = new URLSearchParams({ access_token:token, v:VK_VER,
      ...Object.fromEntries(Object.entries(params).map(([k,v])=>[k,String(v??'')])) }).toString();
    const data = await vkFetchJson(`${VK_API}/${method}?${q}`);
    if(data?.error){
      const code=Number(data.error.error_code);
      const msg=data.error.error_msg||(`VK error ${code}`);
      if(code===5) throw new Error('токен недействителен или истёк');
      throw new Error(msg);
    }
    return data?.response;
  }
  async function checkToken(raw){
    const t = extractVkToken(String(raw||'').trim());
    if(!t) return {ok:false, error:'Не похоже на токен VK. Вставь ссылку целиком (с access_token) или сам токен.'};
    if(t.length<20) return {ok:false, error:'Токен слишком короткий — скопируй его полностью.'};
    try{
      const resp = await vkRequestTok(t, 'account.get', {count:1});
      const uid = Array.isArray(resp) && resp[0] ? resp[0].id : '';
      return {ok:true, token:t, userId:String(uid||'')};
    }catch(e){
      const m = String((e && e.message) || e);
      if(/deleted or banned/i.test(m)) return {ok:false, error:'Аккаунт VK удалён или заблокирован — войни другим аккаунтом.'};
      return {ok:false, error:'Токен не прошёл проверку: '+m};
    }
  }

  // ---- Playlists (localStorage) ----
  function loadPlaylists(){
    const list = loadJSON(LS_PLAYLISTS, null);
    if(Array.isArray(list) && list.length) return list;
    const seed=[{ id:'pl_default', name:'Мой плейлист', createdAt:Date.now(), updatedAt:Date.now(), tracks:[] }];
    saveJSON(LS_PLAYLISTS, seed); return seed;
  }
  function savePlaylists(list){ saveJSON(LS_PLAYLISTS, list); return list; }
  function uid(prefix='id'){ return prefix+'_'+Math.random().toString(36).slice(2,10)+Date.now().toString(36).slice(-4); }
  async function listPlaylists(){ return loadPlaylists(); }
  async function createPlaylist(name){ const list=loadPlaylists(); const pl={id:uid('pl'),name:String(name||'Новый плейлист').trim()||'Новый плейлист',createdAt:Date.now(),updatedAt:Date.now(),tracks:[]}; list.push(pl); savePlaylists(list); return pl; }
  async function renamePlaylist(id,name){ const list=loadPlaylists(); const pl=list.find(p=>p.id===id); if(pl){ pl.name=String(name||pl.name).trim()||pl.name; pl.updatedAt=Date.now(); savePlaylists(list);} return pl||null; }
  async function deletePlaylist(id){ let list=loadPlaylists(); list=list.filter(p=>p.id!==id); if(!list.length) list=[{id:'pl_default',name:'Мой плейлист',createdAt:Date.now(),updatedAt:Date.now(),tracks:[]}]; savePlaylists(list); return {ok:true}; }
  async function duplicatePlaylist(id){ const list=loadPlaylists(); const src=list.find(p=>p.id===id); if(!src) return null; const copy={...JSON.parse(JSON.stringify(src)), id:uid('pl'), name:src.name+' (копия)', createdAt:Date.now(), updatedAt:Date.now()}; list.push(copy); savePlaylists(list); return copy; }
  async function addMusicTracks(playlistId, sources){
    const list=loadPlaylists(); const pl=list.find(p=>p.id===playlistId) || list[0];
    const srcs = Array.isArray(sources)?sources:[sources];
    for(const s of srcs){
      if(!s) continue;
      if(typeof s === 'object' && (s.src || s.url || s.id)){
        const t = s.id ? { ...s } : { id: uid('trk'), title:s.title||s.name||'Track', artist:s.artist||'', album:s.album||'', duration:Number(s.duration||0), src:s.src||s.url||'', cover:s.cover||null, source:s.source||'local', originalSrc:s.originalSrc||s.src||s.url||'' };
        if(!t.src && t.originalSrc) t.src=t.originalSrc;
        if(t.src) pl.tracks.push(t);
      } else if(typeof s === 'string'){
        pl.tracks.push({ id:uid('trk'), title:decodeURIComponent((s.split('/').pop()||'Track').replace(/\.[^.]+$/,'')), artist:'', album:'', duration:0, src:s, originalSrc:s, cover:null, source:/^https?:/i.test(s)?'url':'local' });
      }
    }
    pl.updatedAt=Date.now(); savePlaylists(list); return pl;
  }
  async function removeMusicTrack(playlistId, trackId){ const list=loadPlaylists(); const pl=list.find(p=>p.id===playlistId); if(pl){ pl.tracks=pl.tracks.filter(t=>t.id!==trackId); pl.updatedAt=Date.now(); savePlaylists(list);} return pl; }
  async function clearMusicPlaylist(playlistId){ const list=loadPlaylists(); const pl=list.find(p=>p.id===playlistId); if(pl){ pl.tracks=[]; pl.updatedAt=Date.now(); savePlaylists(list);} return pl; }
  async function reorderMusicTrack(playlistId, trackId, toIndex){ const list=loadPlaylists(); const pl=list.find(p=>p.id===playlistId); if(!pl) return null; const from=pl.tracks.findIndex(t=>t.id===trackId); if(from<0) return pl; const [it]=pl.tracks.splice(from,1); pl.tracks.splice(Math.max(0,Math.min(pl.tracks.length,Number(toIndex)||0)),0,it); pl.updatedAt=Date.now(); savePlaylists(list); return pl; }
  async function shuffleMusicPlaylist(playlistId){ const list=loadPlaylists(); const pl=list.find(p=>p.id===playlistId); if(!pl) return null; for(let i=pl.tracks.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [pl.tracks[i],pl.tracks[j]]=[pl.tracks[j],pl.tracks[i]]; } pl.updatedAt=Date.now(); savePlaylists(list); return pl; }

  // ---- Files (web) ----
  function pickFiles(accept,multiple=true){
    return new Promise(resolve=>{
      const inp=document.createElement('input'); inp.type='file'; inp.accept=accept||'audio/*'; inp.multiple=multiple;
      inp.onchange=()=>{ const files=[...(inp.files||[])]; resolve(files); }; inp.click();
    });
  }
  async function chooseMusicFiles(){
    const files=await pickFiles('audio/*,.m3u,.m3u8', true);
    return files.map(f=>{ const url=URL.createObjectURL(f); return { name:f.name, path:url, url, size:f.size, type:f.type, _blobUrl:url, title:f.name.replace(/\.[^.]+$/,'') }; });
  }
  async function chooseMusicFolder(){ return await chooseMusicFiles(); }
  async function scanMusicFolder(){ return []; }
  async function chooseMusicPlaylistFile(){ const files=await pickFiles('.m3u,.m3u8,.json', false); return files[0]||null; }
  async function importMusicPlaylist(playlistId, filePath){
    // for web filePath may be a File object or blob url; basic support
    return { ok:false, error:'Импорт файла плейлиста на мобильной версии: выбери файл через \"Добавить\".' };
  }
  async function exportMusicPlaylist(playlistId, format='m3u8'){
    const list=loadPlaylists(); const pl=list.find(p=>p.id===playlistId); if(!pl) return {ok:false};
    const lines=['#EXTM3U', ...pl.tracks.map(t=>`#EXTINF:${Math.round(t.duration||0)},${t.artist||''} - ${t.title||''}\n${t.src||t.originalSrc||''}`)];
    const blob=new Blob([lines.join('\n')],{type:'audio/x-mpegurl'});
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=(pl.name||'playlist')+'.m3u8'; a.click();
    return {ok:true};
  }

  // ---- Sources / lyrics / misc ----
  async function prepareMusicSource(source){ return String(source||''); }
  async function getLyrics(media){
    const artist=String(media?.artist||'').trim();
    const title=String(media?.title||'').trim();
    if(!artist && !title) return { ok:true, found:false };
    const toResult=(x,src)=>{
      const synced=(x&&x.syncedLyrics)?parseLrc(x.syncedLyrics):null;
      const plain=(x&&x.plainLyrics)?String(x.plainLyrics).split(/\r?\n/).map(s=>s.trim()).filter(Boolean):[];
      if((synced&&synced.length)||plain.length) return { ok:true, found:true, syncedLines:synced, plainLines:plain, source:src };
      return null;
    };
    const norm=s=>String(s||'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
    // 1) LRCLIB — точное совпадение (artist + track + album)
    try{
      const q=new URLSearchParams({ track_name:title, artist_name:artist });
      if(media&&media.album) q.set('album_name', String(media.album));
      const r=await netFetchText('https://lrclib.net/api/get?'+q.toString(), {timeout:9000});
      if(r.ok){
        let x=null; try{ x=JSON.parse(r.text); }catch{}
        const hit=toResult(x,'lrclib'); if(hit) return hit;
      }
    }catch{}
    // 2) LRCLIB — артист + название
    try{
      const r=await netFetchText(`https://lrclib.net/api/search?artist_name=${encodeURIComponent(artist)}&track_name=${encodeURIComponent(title)}`, {timeout:9000});
      if(r.ok){
        const list=JSON.parse(r.text);
        const arr=(Array.isArray(list)?list:[]).filter(x=>x&&(x.syncedLyrics||x.plainLyrics));
        const exact=arr.find(x=>norm(x.artist)===norm(artist)&&norm(x.trackName||x.name||title)===norm(title))||arr[0];
        const hit=toResult(exact,'lrclib'); if(hit) return hit;
      }
    }catch{}
    // 3) LRCLIB — только по названию: у многих треков VK артист записан
    //    иначе («feat.», заглавные, транслит), и совпадение по паре не бьётся
    try{
      if(title){
        const r=await netFetchText(`https://lrclib.net/api/search?track_name=${encodeURIComponent(title)}`, {timeout:9000});
        if(r.ok){
          const list=JSON.parse(r.text);
          const arr=(Array.isArray(list)?list:[]).filter(x=>x&&(x.syncedLyrics||x.plainLyrics));
          const exact=arr.find(x=>norm(x.trackName||x.name||'')===norm(title))||arr[0];
          const hit=toResult(exact,'lrclib'); if(hit) return hit;
        }
      }
    }catch{}
    // 4) VK — текст по lyrics_id (треки VK отдают его в audio.get)
    try{
      const lid=Number((media&& (media.lyricsId||media.lyrics_id))||0);
      if(lid && settings.vkAccessToken){
        const res=await vkRequest('audio.getLyrics',{ lyrics_id:lid });
        const txt=String((res&&res.lyrics)||'').trim();
        if(txt) return { ok:true, found:true, syncedLines:[], plainLines:txt.split(/\r?\n/).map(s=>s.trim()).filter(Boolean), source:'vk' };
      }
    }catch{}
    return { ok:true, found:false, source:'none' };
  }
  function parseLrc(lrc){
    const lines=[]; const re=/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)/;
    for(const raw of String(lrc).split(/\r?\n/)){
      const m=raw.match(re); if(!m) continue;
      const t=(+m[1])*60+(+m[2])+(+(m[3]||0))/ (m[3]&&m[3].length===3?1000:100);
      const text=m[4].trim(); if(text) lines.push({time:t,text});
    }
    lines.sort((a,b)=>a.time-b.time);
    for(let i=0;i<lines.length;i++) lines[i].end = lines[i+1]?lines[i+1].time : lines[i].time+4;
    return lines;
  }
  async function transcribeLyrics(){ return { ok:false, found:false, error:'Транскрибация доступна в ПК-версии.' }; }
  async function getSettings(){ return { ...settings }; }
  async function patchSettings(patch){ settings={...settings, ...(patch||{})}; saveSettings(); return {ok:true, settings:{...settings}}; }
  async function updateMusicPlayerState(){ /* no-op on mobile */ }
  async function mediaCommand(cmd, arg, sourceFilter){
    const m = window.FirmyMusic;
    if(!m) return {ok:false};
    if(cmd==='play') m.playTrack(m.getState().track, m.getState().queue);
    else if(cmd==='pause' || cmd==='playpause') m.toggle();
    else if(cmd==='next') m.next();
    else if(cmd==='previous'||cmd==='prev') m.previous();
    else if(cmd==='seek') m.seek(Number(arg)||0);
    return {ok:true};
  }

  // ---- Media Session ----
  function syncMediaSession(state){
    try{
      if(!('mediaSession' in navigator)) return;
      const t=state?.currentTrack||state?.track;
      if(t){
        // Метаданные и обработчики ставим ТОЛЬКО при смене трека — раньше
        // это выполнялось на каждый emit (4 раза в секунду) без нужды.
        const key=String(t.id||'')+'|'+String(t.title||'')+'|'+String(t.artist||'');
        if(key!==window.__fmMsKey){
          window.__fmMsKey=key;
          navigator.mediaSession.metadata = new MediaMetadata({
            title:t.title||'', artist:t.artist||'', album:t.album||'',
            artwork: t.cover ? [{src:t.cover, sizes:'512x512', type:'image/jpeg'}] : []
          });
        }
      }
      if(!window.__fmMsHandlers){
        window.__fmMsHandlers=1;
        navigator.mediaSession.setActionHandler('play', ()=>window.FirmyMusic?.toggle());
        navigator.mediaSession.setActionHandler('pause', ()=>window.FirmyMusic?.toggle());
        navigator.mediaSession.setActionHandler('previoustrack', ()=>window.FirmyMusic?.previous());
        navigator.mediaSession.setActionHandler('nexttrack', ()=>window.FirmyMusic?.next());
      }
    }catch{}
  }

  window.firmy = {
    getSettings, patchSettings, onSettingsChanged,
    remoteMusicSearch, remoteMusicRecommendations, remoteMusicMyTracks, remoteMusicPlaylists, remoteMusicPlaylistTracks, remoteMusicPlaylistAll,
    remoteMusicFriends, remoteMusicFriendTracks, remoteMusicFriendTracksAll,
    setVKCredentials, getVKStatus, loginVK, loginVKPass, verifyVK, checkToken,
    blessVk, getBlessStatus:()=>({ status: window.__fmBlessStatus || 'не запускалось', log: (window.__fmBlessLog || []).slice() }),
    audioReady: isAudioOk,
    prepareMusicSource,
    listPlaylists, createPlaylist, renamePlaylist, deletePlaylist, duplicatePlaylist,
    addMusicTracks, removeMusicTrack, clearMusicPlaylist, reorderMusicTrack, shuffleMusicPlaylist,
    chooseMusicFiles, chooseMusicFolder, scanMusicFolder, chooseMusicPlaylistFile, importMusicPlaylist, exportMusicPlaylist,
    getLyrics, transcribeLyrics,
    updateMusicPlayerState, mediaCommand, onMusicPlayerCommand,
    // native: открывает Safari / буфер обмена через мост ContentView
    openExternal:(url)=>{ try{ window.webkit.messageHandlers.native.postMessage({type:'openExternal', url:String(url||'')}); }catch(e){ try{ window.open(url,'_blank'); }catch{} } },
    clipboardGet:()=>new Promise((resolve)=>{
      try{
        window.__firmyClipboardResolve = resolve;
        window.webkit.messageHandlers.native.postMessage({type:'clipboardGet'});
        setTimeout(()=>{ if(window.__firmyClipboardResolve===resolve){ window.__firmyClipboardResolve=null; resolve(''); } }, 8000);
      }catch(e){ resolve(''); }
    }),
    copyText:(t)=>navigator.clipboard?.writeText(String(t||'')),
  };

  // expose for music-player hooks
  window.FirmyMobileBridge = { syncMediaSession, settings };
})();