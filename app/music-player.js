'use strict';

(function(){
  const EQ_BAND_COUNT=32;
  const EQ_FREQUENCIES=Array.from({length:EQ_BAND_COUNT},(_,i)=>Math.round(20*Math.pow(20000/20,i/(EQ_BAND_COUNT-1))));
  const DEFAULT_BAND={gain:0,q:1.41,type:'peaking',enabled:true};
  const PRESETS={
    flat:Array(EQ_BAND_COUNT).fill(0),
    'bass-boost':EQ_FREQUENCIES.map((f,i)=>f<120?7:f<250?4:f<500?1.5:0),
    'treble-boost':EQ_FREQUENCIES.map((f,i)=>f>8000?5:f>4000?3:f>2000?1.2:0),
    vocal:EQ_FREQUENCIES.map(f=>f>=200&&f<=4000?(f>=500&&f<=2000?4:2):(f<120||f>6000?-2:0)),
    rock:EQ_FREQUENCIES.map(f=>f<120?4:f<500?1.5:f<2000?0:f<5000?2.5:4),
    pop:EQ_FREQUENCIES.map(f=>f<120?-1:f<250?1:f<2000?2:f<5000?3:1.5),
    jazz:EQ_FREQUENCIES.map(f=>f<120?3:f<500?1.5:f<2000?0:f<5000?1.5:3),
    classical:EQ_FREQUENCIES.map(f=>f<120?2:f<500?1:f<2000?0:f<5000?1.5:2.5),
    electronic:EQ_FREQUENCIES.map(f=>f<80?5:f<250?2.5:f<1000?-1:f<5000?3:4),
    'hip-hop':EQ_FREQUENCIES.map(f=>f<80?5:f<250?3:f<1000?-1:f<3000?1.5:2),
    podcast:EQ_FREQUENCIES.map(f=>f<100?-4:f>=150&&f<=5000?4:(f>6000?-2:0)),
    loudness:EQ_FREQUENCIES.map(f=>f<100?5:f<500?2:f<2000?0:f<5000?2:4),
    acoustic:EQ_FREQUENCIES.map(f=>f<150?2:f<500?1:f<2000?1.5:f<5000?2:1),
    dance:EQ_FREQUENCIES.map(f=>f<100?4.5:f<300?2:f<1000?-1.5:f<5000?3:4),
    'bass-monster':EQ_FREQUENCIES.map(f=>f<80?8:f<160?6:f<320?3.5:f<700?1:f<2000?-1:0),
    warm:EQ_FREQUENCIES.map(f=>f<150?3:f<500?1.5:f<2500?0:f<6000?-1.5:-3),
    crystal:EQ_FREQUENCIES.map(f=>f<120?-1.5:f<1000?0:f<5000?2:f<10000?4:5),
    fullness:EQ_FREQUENCIES.map(f=>f<80?3:f<250?1.5:f<1200?0:f<5000?1.5:2),
    'bass-reducer':EQ_FREQUENCIES.map(f=>f<120?-5:f<250?-3:0),
    'treble-reducer':EQ_FREQUENCIES.map(f=>f>8000?-5:f>4000?-3:0)
  };
  function cloneBands(){return EQ_FREQUENCIES.map((frequency,index)=>({frequency,gain:0,q:1.41,type:'peaking',enabled:true,id:index}));}
  function defaultEQ(){return {enabled:true,preamp:0,balance:0,bands:cloneBands(),preset:'flat',compressor:false,compressorThreshold:-18,compressorRatio:3,compressorAttack:.003,compressorRelease:.25,limiter:true,speed:1,volume:1,preservesPitch:true,shuffle:false,repeat:'off',crossfade:0,fullness:.35};}
  function clamp(n,min,max){const v=Number(n);return Number.isFinite(v)?Math.min(max,Math.max(min,v)):min;}
  function fmtTime(ms){const t=Math.max(0,Math.round((Number(ms)||0)/1000));const h=Math.floor(t/3600);const m=Math.floor((t%3600)/60);const s=t%60;return h?`${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`:`${m}:${String(s).padStart(2,'0')}`;}
  function parseLrc(input){const lines=[];if(!input)return lines;for(const raw of String(input).split(/\r?\n/)){let rest=raw;const tags=[];let match;const regex=/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;while((match=regex.exec(raw))){const ms=Number(match[1])*60000+Number(match[2])*1000+(match[3]?Number(match[3].padEnd(3,'0').slice(0,3)):0);tags.push(ms);rest=raw.slice(regex.lastIndex);}if(!tags.length)continue;const text=rest.trim();if(!text)continue;for(const timeMs of tags)lines.push({timeMs,text});}lines.sort((a,b)=>a.timeMs-b.timeMs);return lines;}
  /* Обычный текст → тайминг по длительности трека, чтобы karaoke шёл строка в строку */
  function synthesizePlain(lines,durationMs){const texts=(Array.isArray(lines)?lines:[]).map(x=>String(x||'').trim()).filter(Boolean);const n=texts.length;if(!n)return [];const dur=Math.max(5000,Number(durationMs)||0);const start=dur*0.04;const usable=Math.max(1000,dur*0.88-start);const weights=texts.map(t=>Math.max(8,t.length));const total=weights.reduce((a,b)=>a+b,0);let cursor=start;return texts.map((text,i)=>{const timeMs=Math.round(cursor);cursor+=usable*(weights[i]/total);return {timeMs,text};});}

  /* ДВА аудио-элемента (фикс фона 6.40, расширен в 8.0):
     - fgEl «графовый» — звук идёт через WebAudio (EQ, громкость, спектр).
       WebKit при уходе страницы в фон обычно ПРЕКРАЩАЕТ обработку графа —
       тогда элемент крутит время, а звук не идёт. НО если AudioContext
       остаётся живым, граф работает и в фоне — и эквалайзер действует.
     - bgEl «сырой» — обычный <audio> БЕЗ WebAudio: звук в фоне идёт всегда
       (стандартный путь WKWebView + UIBackgroundModes=audio), но без EQ.
     Стратегия 8.0: в фоне СНАЧАЛА пробуем остаться на графе (EQ включён);
     как только граф мёртв (контекст suspended / анализатор замёрз) —
     уходим на сырой элемент. Переменная audio всегда указывает на
     АКТИВНЫЙ элемент; возврат в приложение всегда на fgEl (с позицией).
     Стратегия 9.0: корень проблемы — WebKit САМ переводит AudioContext в
     suspended при уходе в фон. Этого можно избежать штатно, см.
     ensureAudioSessionPlayback() ниже: navigator.audioSession.type=
     'playback' → AudioContext переопределяет фоновое ограничение, граф НЕ
     останавливается → эквалайзер действует и в фоне. */
  const fgEl=new Audio();fgEl.preload='metadata';fgEl.crossOrigin='anonymous';
  const bgEl=new Audio();bgEl.preload='metadata';
  let audio=fgEl;
  let bgActive=false;let swapping=false;
  let corsFallback=false; // если сервер не отдаёт CORS — играем без EQ, но со звуком
  let eqBypassed=false;
  let ctx=null;let sourceNode=null;let preamp=null;let eqNodes=[];let stereoPanner=null;let compressor=null;let limiter=null;let outputGain=null;let analyser=null;let reverb=null;let reverbGain=null;let audioConnected=false;
  let playlists=[];let currentPlaylistId='__all__';let currentTrack=null;let currentTrackId='';let currentQueue=[];let explicitQueue=false;let skipping=false;let waveMode=false;let waveBusy=false;
  let lyrics={found:false,syncedLines:[],plainLines:[]};let lyricsKey='';
  let eq=defaultEQ();let listeners=[];let positionMs=0;let durationMs=0;let pendingSeekMs=0;let searchQuery='';let filter='all';let currentSource='';let lastError='';let hls=null;let listeningHistory=[];
  let spectrumRaf=null;let artworkCache=new Map();
  /* userPause=true — пауза, которую запросил ПОЛЬЗОВАТЕЛЬ (кнопка/смена трека).
     false — «системная» пауза (свернули приложение, экран, звонок): такую
     нельзя отдавать нативу как «false» и надо пытаться вернуть самостоятельно. */
  let userPause=false;let bgResumeTries=0;

  function emit(){const state=snapshot();for(const cb of listeners){try{cb(state);}catch{ /* noop */ }}window.firmy?.updateMusicPlayerState?.(state);}
  /* Нативной части нужно знать, что звук реально идёт: только при активной
     playback-сессии iOS выделяет приложению фоновое время, поэтому музыка
     продолжает играть при сворачивании приложения и выключенном экране. */
  function notifyNativeAudio(on){
    try{
      const n=window.FirmyMobileNative;
      if(!n) return;
      if(on && typeof n.audioSession==='function') n.audioSession();
      if(typeof n.audioPlaying==='function') n.audioPlaying(on);
    }catch{ /* noop */ }
  }
  /* ГЛАВНЫЙ ВРАГ ФОНОВОГО ЗВУКА (6.30): весь звук идёт через WebAudio-граф
     (EQ + громкость — на iOS audio.volume игнорируется). createMediaElementSource
     перенаправляет вывод <audio> ВНУТРЬ контекста, а WebKit при сворачивании
     приложения / выключении экрана перевешивает AudioContext в suspended.
     Результат — тот самый баг: элемент продолжает листать треки и время,
     но звук не идёт. Лечение: из фона держим контекст живым (resume) и
     периодически напоминаем нативу про playback-сессию. */
  function resumeContext(){
    try{
      if(ctx && ctx.state==='suspended'){
        const p=ctx.resume(); if(p&&typeof p.catch==='function') p.catch(()=>{});
      }
    }catch{ /* noop */ }
  }
  /* Диагностика фона: кольцевой лог последних событий (виден в
     «Ещё → Диагностика», window.__fmBgLog). Натив тоже может писать
     сюда через window.__fmBgNote(...). */
  const bgLogBuf=[];
  function bgLog(msg){
    try{
      const t=new Date().toTimeString().slice(0,8);
      bgLogBuf.push(t+' '+msg);
      if(bgLogBuf.length>70) bgLogBuf.shift();
      window.__fmBgLog=bgLogBuf;
    }catch{ /* noop */ }
  }
  window.__fmBgNote=function(m){ bgLog('native: '+m); };
  /* ===== ФОНОВЫЙ EQ (9.0): НЕ даём WebKit убить граф в фоне =====
     Первопричина бага 8.0 («звук в фоне как без эквалайзера») найдена в
     исходниках WebKit:
       1) MediaSessionManagerIOS.mm: addRestriction(WebAudio,
          BackgroundProcessPlaybackRestricted) — на iOS WebAudio ЗАПРЕЩЁН
          играть в фоне;
       2) при уходе приложения в фон MediaSessionManagerInterface::
          applicationDidEnterBackground() шлёт сессии прерывание
          EnteringBackground;
       3) PlatformMediaSession::beginInterruption() ПЕРЕД паузой спрашивает
          клиента shouldOverrideBackgroundPlaybackRestriction();
       4) AudioContext::shouldOverrideBackgroundPlaybackRestriction()
          возвращает true ТОЛЬКО когда у документа playback-сессия:
          hasPlayBackAudioSession() → navigator.audioSession.type ∈
          {playback, playAndRecord} (DOMAudioSession::typeForDocument);
       5) иначе — setState(Interrupted) + suspendPlayback(): граф WebAudio
          останавливается, <audio> крутит трек без обработки. Ровно то,
          что слышно на устройстве: звук есть, EQ нет.
     Лечение: ставим navigator.audioSession.type='playback' ПРИ ЗАГРУЗКЕ
     страницы (до первого ухода в фон — прерывание проверяет тип в момент
     доставки), повторяем при сворачивании и в фоновом стороже. Один раз
     поставленный тип сохраняется на время жизни страницы; setter у нас
     идемпотентен (пишем только если тип не совпал). Если API недоступен
     (audioSessionOk=false) — откатываемся на поведение 7.0: уход на сырой
     элемент сразу, без задержек (звук гарантирован). */
  let audioSessionOk=false;
  function ensureAudioSessionPlayback(){
    try{
      const s=(typeof navigator!=='undefined')?navigator.audioSession:null;
      if(!s) return false;
      if(s.type!=='playback'){
        try{ s.type='playback'; }
        catch(e){ bgLog('audioSession.type set failed: '+((e&&e.message)||e)); }
      }
      const ok=s.type==='playback';
      if(ok!==audioSessionOk){
        audioSessionOk=ok;
        bgLog('navigator.audioSession.type='+s.type+' -> bg override '+(ok?'ON':'OFF'));
      }
      return ok;
    }catch(e){ bgLog('audioSession unavailable: '+((e&&e.message)||e)); return false; }
  }
  ensureAudioSessionPlayback(); // тип должен быть установлен ДО первого ухода в фон
  /* Фоновый сторож. Работает ВСЕГДА, пока должен идти трек (а не только
     когда страница скрыта): экран может погаснуть в любой момент, WebKit всё
     равно перевешивает AudioContext в suspended — и без сторожа звук умирает,
     а время продолжает идти (тот самый баг «играет, но не слышно»).
     Каждый тик: поднимаем контекст, напоминаем нативу playback-сессию,
     самолечимся (см. swapToBg) и возвращаем <audio> после системной паузы. */
  let bgWatch=null; let bgTickN=0; let bgPlayFails=0;
  function pageHidden(){ return typeof document!=='undefined' && document.visibilityState==='hidden'; }
  /* ===== ФОН С ЭКВАЛАЙЗЕРОМ (8.0) =====
     Раньше в фоне мы ВСЕГДА уходили на «сырой» элемент — звук был, но EQ /
     лимiter / громкость отключались. Теперь сначала пробуем ОСТАТЬСЯ на
     графовом элементе: если WebKit не перевесил AudioContext, граф продолжает
     обрабатывать звук и в фоне (эквалайзер действует). Если граф мёртв
     (контекст suspended либо анализатор молчит/замёрз) — уходим на сырой
     элемент, как раньше: звук есть всегда, EQ только впереди. */
  let bgProbeTimer=null; let lastBgAnalyser=null; let bgProbeTries=0;
  const GRAPH_RESUME_TRIES=2; // сколько раз пробуем поднять контекст перед уходом на сырой
  function graphOkInBg(){ return Boolean(ctx&&audioConnected&&ctx.state==='running'); }
  function readAnalyser(){
    if(!analyser) return null;
    try{
      const n=analyser.fftSize||1024;
      const arr=new Float32Array(n);
      if(typeof analyser.getFloatTimeDomainData==='function') analyser.getFloatTimeDomainData(arr);
      else if(typeof analyser.getByteTimeDomainData==='function'){
        const b=new Uint8Array(n); analyser.getByteTimeDomainData(b);
        for(let i=0;i<n;i++) arr[i]=(b[i]-128)/128;
      } else return null;
      return arr;
    }catch{ return null; }
  }
  function sameSignal(a,b){
    if(!a||!b||a.length!==b.length) return false;
    for(let i=0;i<a.length;i++){ if(a[i]!==b[i]) return false; }
    return true;
  }
  function peakOf(a){ let p=0; for(let i=0;i<a.length;i++){ const v=a[i]<0?-a[i]:a[i]; if(v>p) p=v; } return p; }
  /* Запас на случай, если WebKit всё же перевесил контекст, хотя playback-
     сессия подтверждена: сначала пробуем поднять граф (resume) — это
     заканчивается быстро (GRAPH_RESUME_TRIES × 200мс), и только потом уходим
     на сырой элемент. Если API сессии недоступен (audioSessionOk=false) —
     запас НЕ включаем: уходим сразу, как в 7.0, без лишней тишины. */
  function graphResumeWorth(){ return Boolean(audioSessionOk && ctx && audioConnected && ctx.state==='suspended'); }
  /* Гарантия звука: в фоне уводим на сырой элемент ТОЛЬКО если граф мёртв. */
  function ensureRawIfGraphDead(){
    if(bgActive||swapping||userPause||!currentTrack||!pageHidden()) return;
    if(graphOkInBg()) return;           // граф жив → EQ продолжает работать в фоне
    if(graphResumeWorth() && bgProbeTries<GRAPH_RESUME_TRIES){
      bgProbeTries++;
      bgLog('hidden & graph suspended -> resume try '+bgProbeTries+'/'+GRAPH_RESUME_TRIES+' (keep EQ)');
      resumeContext();
      scheduleGraphProbe();
      return;
    }
    bgLog('hidden & graph not playable -> swapToBg');
    swapToBg();
  }
  function cancelGraphProbe(){ if(bgProbeTimer){ try{clearTimeout(bgProbeTimer);}catch{} bgProbeTimer=null; } }
  function scheduleGraphProbe(){
    if(bgProbeTimer||bgActive||userPause||!currentTrack||!pageHidden()) return;
    bgProbeTimer=setTimeout(()=>{ bgProbeTimer=null; probeGraph(); },350);
  }
  /* Короткий пробник: контекст формально запущен, но WebKit мог заморозить
     обработку, не меняя state. Читаем анализатор дважды с паузой: если сигнал
     не обновился (или его нет) — граф мёртв, уходим на сырой элемент. */
  function probeGraph(){
    if(bgActive||userPause||!currentTrack||!pageHidden()) return;
    if(!graphOkInBg()){
      // контекст suspended: при подтверждённой playback-сессии даём ему
      // шанс подняться (resume), прежде чем отказаться от EQ в фоне
      if(graphResumeWorth() && bgProbeTries<GRAPH_RESUME_TRIES){
        bgProbeTries++;
        bgLog('probe: context suspended -> resume try '+bgProbeTries+'/'+GRAPH_RESUME_TRIES);
        resumeContext();
        bgProbeTimer=setTimeout(()=>{ bgProbeTimer=null; probeGraph(); },200);
        return;
      }
      bgLog('probe: context not running -> swapToBg'); swapToBg(); return;
    }
    bgProbeTries=0;
    const a=readAnalyser();
    if(!a){ bgLog('probe: analyser unavailable -> swapToBg'); swapToBg(); return; }
    bgProbeTimer=setTimeout(()=>{
      bgProbeTimer=null;
      if(bgActive||userPause||!currentTrack||!pageHidden()) return;
      const b=readAnalyser();
      const frozen=sameSignal(a,b);
      const silent=b?peakOf(b)<0.0002:true;
      if(!graphOkInBg()||frozen||silent){
        bgLog('probe: graph dead in bg (frozen='+frozen+' silent='+silent+') -> swapToBg (EQ off, sound on)');
        swapToBg();
      } else {
        bgLog('probe: graph ALIVE in bg -> EQ stays active');
        lastBgAnalyser=b;
      }
    },90);
  }
  function bgTick(){
    if(!currentTrack || audio.ended){ stopBgWatch(); return; }
    resumeContext();
    ensureAudioSessionPlayback(); // напоминаем WebKit про playback-сессию
    // нативу напоминаем про сессию не каждый тик, а ~раз в 6с
    // (у натива есть собственный keep-alive таймер — это второй эшелон)
    if((bgTickN++ % 4)===0){
      try{
        const n=window.FirmyMobileNative;
        if(n && typeof n.audioSession==='function') n.audioSession();
      }catch{ /* noop */ }
    }
    // САМОЛЕЧЕНИЕ: страница скрыта, а звук всё ещё «на графе».
    // Если граф МЁРТВ (контекст suspended / анализатор замёрз) — уводим на
    // сырой элемент (звук есть, EQ нет), но сначала даём контексту шанс
    // подняться (см. ensureRawIfGraphDead). Если граф ЖИВ — остаёмся на нём:
    // эквалайзер продолжает действовать в фоне.
    if(!bgActive && pageHidden() && !userPause){
      if(!graphOkInBg()){
        ensureRawIfGraphDead();
        return;
      }
      const cur=readAnalyser();
      if(cur && lastBgAnalyser && sameSignal(lastBgAnalyser,cur)){
        bgLog('watch: analyser frozen in background -> swapToBg');
        swapToBg();
        return;
      }
      lastBgAnalyser=cur;
    }
    if(audio.paused && !userPause){
      if(bgActive) bgLog('watch: raw element paused -> retry play (fails='+bgPlayFails+')');
      try{
        const p=audio.play();
        if(p&&typeof p.catch==='function') p.catch(err=>{ bgPlayFails++; bgLog('watch: play rejected: '+((err&&err.message)||err)); });
      }catch(e){ bgPlayFails++; bgLog('watch: play threw: '+e); }
      // Долгие неудачи сырого элемента ТОЛЬКО на видимой странице —
      // откатываемся к графовому (в фоне откат = гарантированное молчание:
      // там WebAudio всё равно suspended, поэтому в фоне только повторяем).
      if(bgActive && bgPlayFails>=10 && !pageHidden()){
        bgLog('watch: raw element keeps failing while visible -> swapToFg');
        swapToFg();
      }
    } else {
      bgPlayFails=0;
    }
  }
  function startBgWatch(){ if(bgWatch) return; bgTickN=0; bgPlayFails=0; bgWatch=setInterval(bgTick,1500); bgTick(); }
  function stopBgWatch(){ if(bgWatch){ clearInterval(bgWatch); bgWatch=null; } }
  /* Наблюдение включается, пока трек должен идти (скрыта страница или нет —
     всё равно: погашенный экран не меняет visibilityState мгновенно). */
  function updateBgWatch(){
    if(currentTrack && !userPause && !audio.ended) startBgWatch();
    else stopBgWatch();
  }
  function snapshot(){const artwork=currentTrack?.artwork||currentTrack?.thumbnail||null;const lyric=currentLyric();return {ok:true,active:Boolean(currentTrack),builtIn:Boolean(currentTrack),source:'FirmyPower',appUserModelId:'FirmyPower',title:currentTrack?.title||'',artist:currentTrack?.artist||'',album:currentTrack?.album||'',albumArtist:currentTrack?.albumArtist||'',artwork,thumbnail:artwork,positionMs,durationMs:durationMs||currentTrack?.durationMs||0,playbackStatus:audio.paused?(currentTrack?'Paused':'Closed'):'Playing',controls:{play:true,pause:true,toggle:true,next:currentQueue.length>1,previous:currentQueue.length>1,stop:true,seek:true},currentTrack,currentTrackId,currentPlaylistId,currentQueue,playlists,lyrics,currentLyric:lyric,lyric,eq,searchQuery,filter,error:lastError,volume:clamp(eq.volume,0,10),speed:audio.playbackRate,shuffle:eq.shuffle,repeat:eq.repeat,wave:waveMode};}
  function currentLyric(){const synced=lyrics.syncedLines||[];const pos=(audio.currentTime||0)*1000+120;let cur='';for(const line of synced){if(line.timeMs<=pos)cur=line.text;else break;}return cur||(!synced.length&&lyrics.plainLines?.[0])||'';}
  function availableLyric(){return currentLyric()||lyrics.syncedLines?.[0]?.text||lyrics.plainLines?.[0]||'';}
  function currentLyricIndex(){const synced=lyrics.syncedLines||[];const pos=(audio.currentTime||0)*1000+120;let index=-1;for(let i=0;i<synced.length;i++){if(synced[i].timeMs<=pos)index=i;else break;}return index;}

  /* Импульс ревера: 1.1с вместо 2.4с — свёртка стала почти вдвое дешевле
     для DSP, на слух разница не слышна (это лёгкая «полнота», не холл). */
  function makeImpulseResponse(){const seconds=1.1;const length=Math.floor(ctx.sampleRate*seconds);const impulse=ctx.createBuffer(2,length,ctx.sampleRate);for(let channel=0;channel<2;channel++){const data=impulse.getChannelData(channel);for(let i=0;i<length;i++){const decay=Math.pow(1-i/length,3.2);data[i]=(Math.random()*2-1)*decay*.55;}}return impulse;}
  function connectEqChain(){
    if(!ctx||!sourceNode||!preamp) return;
    try{ sourceNode.disconnect(); }catch{}
    try{
      let last=preamp;
      sourceNode.connect(preamp);
      for(const node of eqNodes){ last.connect(node); last=node; }
      last.connect(stereoPanner);
      stereoPanner.connect(compressor);
      compressor.connect(limiter);
      limiter.connect(outputGain);
      outputGain.connect(analyser);
      analyser.connect(ctx.destination);
      applyReverb();
      eqBypassed=false;
      applyEQ();
    }catch(e){ /* fallback below */ }
  }
  function bypassEqChain(){
    if(!ctx||!sourceNode) return;
    try{ sourceNode.disconnect(); }catch{}
    try{ sourceNode.connect(ctx.destination); eqBypassed=true; }catch{}
  }
  async function ensureContext(){if(!ctx){ctx=new (window.AudioContext||window.webkitAudioContext)();}if(ctx.state==='suspended')await ctx.resume();if(!audioConnected){try{sourceNode=ctx.createMediaElementSource(fgEl);preamp=ctx.createGain();stereoPanner=ctx.createStereoPanner();compressor=ctx.createDynamicsCompressor();limiter=ctx.createDynamicsCompressor();outputGain=ctx.createGain();analyser=ctx.createAnalyser();analyser.fftSize=1024;analyser.smoothingTimeConstant=.82;analyser.minDecibels=-90;analyser.maxDecibels=-10;reverb=ctx.createConvolver();reverb.buffer=makeImpulseResponse();reverbGain=ctx.createGain();reverbGain.gain.value=.12;eqNodes=EQ_FREQUENCIES.map((frequency,i)=>{const node=ctx.createBiquadFilter();node.type='peaking';node.frequency.value=frequency;node.Q.value=1.41;node.gain.value=0;return node;});connectEqChain();audioConnected=true;applyEQ();}catch(err){lastError=`Audio EQ недоступен: ${err.message}`;}}return ctx;}
  /* Громкость: на iOS audio.volume ИГНОРИРУЕТСЯ (всегда читается 1) —
     поэтому реальная громкость живёт в outputGain звукового графа.
     Пока граф не создан (до первого трека) — ставим в audio.volume.
     Диапазон 0..10 (0..1000%). HTMLMediaElement.volume капается на 1.0
     браузером, поэтому буст >100% работает только через граф (outputGain). */
  function applyVolumeNodes(){
    const v=clamp(eq.volume,0,10);
    const vEl=clamp(v,0,1);
    const graph=Boolean(ctx&&audioConnected&&outputGain&&!eqBypassed);
    // графовый элемент всегда на полной громкости (ею рулит outputGain),
    // сырой фоновый — на «нашей», если платформа умеет (iOS игнорирует)
    try{fgEl.volume=graph?1:vEl;}catch{ /* noop */ }
    try{ if(bgActive) bgEl.volume=vEl; }catch{ /* noop */ }
    if(outputGain)outputGain.gain.value=graph?v:1;
  }
  /* «Полнота» (reverb): ветка с ConvolverNode подключается ТОЛЬКО когда она
     реально нужна. Раньше свёрточная свёртка с импульсом работала ПОСТОЯННО
     даже при fullness=0 — лишняя нагрузка на DSP весь трек. */
  function applyReverb(){
    if(!ctx||!reverb||!reverbGain||!outputGain||!analyser) return;
    try{ outputGain.disconnect(reverb); }catch{}
    try{ reverb.disconnect(reverbGain); }catch{}
    try{ reverbGain.disconnect(analyser); }catch{}
    if(clamp(eq.fullness,0,1) > .02){
      try{
        reverbGain.gain.value = clamp(eq.fullness,0,1)*.45;
        outputGain.connect(reverb);
        reverb.connect(reverbGain);
        reverbGain.connect(analyser);
      }catch{}
    }
  }
  function applyEQ(){if(!ctx||!audioConnected)return;const e=eq;preamp.gain.value=e.enabled?Math.pow(10,clamp(e.preamp,-24,24)/20):1;stereoPanner.pan.value=clamp(e.balance,-1,1);for(let i=0;i<eqNodes.length;i++){const node=eqNodes[i];const band=e.bands?.[i]||DEFAULT_BAND;node.type=band.type||'peaking';node.frequency.value=clamp(band.frequency??EQ_FREQUENCIES[i],20,20000);node.Q.value=clamp(band.q??1.41,.1,18);node.gain.value=e.enabled&&band.enabled!==false?clamp(band.gain, -24,24):0;}if(compressor){if(e.compressor){compressor.threshold.value=clamp(e.compressorThreshold,-60,0);compressor.knee.value=12;compressor.ratio.value=clamp(e.compressorRatio,1,20);compressor.attack.value=clamp(e.compressorAttack,0,1);compressor.release.value=clamp(e.compressorRelease,.01,1);}else{compressor.threshold.value=0;compressor.knee.value=0;compressor.ratio.value=1;compressor.attack.value=.003;compressor.release.value=.25;}}if(limiter){if(e.limiter){limiter.threshold.value=-1;limiter.knee.value=0;limiter.ratio.value=20;limiter.attack.value=.003;limiter.release.value=.1;}else{limiter.threshold.value=0;limiter.knee.value=0;limiter.ratio.value=1;}}applyVolumeNodes();applyReverb();audio.playbackRate=clamp(e.speed,.25,4);audio.preservesPitch=e.preservesPitch!==false;}
  async function saveEQ(){try{await window.firmy.patchSettings({musicEQ:eq});}catch{ /* noop */ }emit();}
  function setEQ(patch){eq={...eq,...patch};applyEQ();saveEQ();}
  function setBand(index,key,value){const bands=[...(eq.bands||cloneBands())];const current={...(bands[index]||{})};current[key]=value;bands[index]=current;eq={...eq,bands,preset:'custom'};applyEQ();saveEQ();}
  function resetEQ(){eq={...eq,preamp:0,bands:cloneBands(),preset:'flat',enabled:true};applyEQ();saveEQ();}
  function applyPreset(name){if(name==='custom')return;const gains=PRESETS[name]||PRESETS.flat;const bands=cloneBands().map((band,i)=>({...band,gain:clamp(gains[i]||0,-24,24)}));eq={...eq,bands,preset:name};applyEQ();saveEQ();}
  function exportEQ(){return JSON.stringify(eq,null,2);}
  function importEQ(json){const parsed=typeof json==='string'?JSON.parse(json):json;eq={...defaultEQ(),...parsed,bands:(parsed.bands||[]).slice(0,EQ_BAND_COUNT).map((band,i)=>({...cloneBands()[i],...band,id:i}))};while(eq.bands.length<EQ_BAND_COUNT)eq.bands.push(cloneBands()[eq.bands.length]);applyEQ();saveEQ();}

  async function refreshPlaylists(){try{playlists=await window.firmy.listPlaylists();if(!currentPlaylistId)currentPlaylistId='__all__';}catch{playlists=[];}emit();return playlists;}
  function currentPlaylist(){if(currentPlaylistId==='__all__')return null;return playlists.find(x=>x.id===currentPlaylistId)||null;}
  function queue(){
    // Явно заданная очередь (VK, «Моя волна», поиск) не должна затираться локальным списком
    if(explicitQueue&&Array.isArray(currentQueue)&&currentQueue.length)return currentQueue;
    if(currentPlaylistId==='__all__'){currentQueue=allTracks();explicitQueue=false;return currentQueue;}
    currentQueue=currentPlaylist()?.tracks||currentQueue||[];explicitQueue=false;return currentQueue;
  }
  async function createPlaylist(name){const r=await window.firmy.createPlaylist(name);await refreshPlaylists();if(r.playlist){currentPlaylistId=r.playlist.id;emit();}return r;}
  async function renamePlaylist(id,name){await window.firmy.renamePlaylist(id,name);await refreshPlaylists();}
  async function deletePlaylist(id){await window.firmy.deletePlaylist(id);if(currentPlaylistId===id)currentPlaylistId='';await refreshPlaylists();}
  async function duplicatePlaylist(id){await window.firmy.duplicatePlaylist(id);await refreshPlaylists();}
  async function addTracksToCurrent(sources){if(!currentPlaylistId||currentPlaylistId==='__all__'){const r=await createPlaylist();currentPlaylistId=r.playlist?.id||currentPlaylistId;}const r=await window.firmy.addMusicTracks(currentPlaylistId,sources);await refreshPlaylists();emit();return r;}
  async function addFiles(){return addTracksToCurrent(await window.firmy.chooseMusicFiles());}
  async function addFolder(){const folder=await window.firmy.chooseMusicFolder();if(!folder)return {ok:false,canceled:true};const tracks=await window.firmy.scanMusicFolder(folder);return addTracksToCurrent(tracks);}
  async function addUrl(url,extra={}){if(!url)return {ok:false};return addTracksToCurrent([{src:url,title:extra.title||'',artist:extra.artist||'',...extra}]);}
  async function removeTrack(trackId){if(currentPlaylistId&&currentPlaylistId!=='__all__')await window.firmy.removeMusicTrack(currentPlaylistId,trackId);await refreshPlaylists();if(currentTrackId===trackId){currentTrack=null;currentTrackId='';audio.pause();audio.src='';}emit();}
  async function clearPlaylist(){if(currentPlaylistId&&currentPlaylistId!=='__all__')await window.firmy.clearMusicPlaylist(currentPlaylistId);await refreshPlaylists();}
  async function reorder(trackId,toIndex){if(currentPlaylistId&&currentPlaylistId!=='__all__')await window.firmy.reorderMusicTrack(currentPlaylistId,trackId,toIndex);await refreshPlaylists();}
  async function shufflePlaylist(){if(currentPlaylistId==='__all__'){currentQueue=myWave(100);explicitQueue=true;emit();return;}if(currentPlaylistId)await window.firmy.shuffleMusicPlaylist(currentPlaylistId);await refreshPlaylists();}
  async function importPlaylist(){if(!currentPlaylistId||currentPlaylistId==='__all__'){const created=await createPlaylist();currentPlaylistId=created.playlist?.id||currentPlaylistId;}const file=await window.firmy.chooseMusicPlaylistFile();if(!file)return {ok:false,canceled:true};const r=await window.firmy.importMusicPlaylist(currentPlaylistId,file);await refreshPlaylists();return r;}
  async function exportPlaylist(format='m3u8'){const playlistId=currentPlaylistId==='__all__'?(playlists[0]?.id||''):currentPlaylistId;if(!playlistId)return {ok:false,error:'Сначала выбери playlist'};return window.firmy.exportMusicPlaylist(playlistId,format);}

  function trackKey(track){return String(track?.id||track?.originalSrc||track?.src||track?.path||[track?.artist||'',track?.title||''].join('-'));}
function allTracks(){const result=[];for(const playlist of playlists||[]){for(const track of playlist.tracks||[])result.push({...track,playlistId:playlist.id,playlistName:playlist.name});}const seen=new Set();return result.filter(track=>{const key=trackKey(track);if(seen.has(key))return false;seen.add(key);return true;});}
function readListeningHistory(){try{const raw=JSON.parse(localStorage.getItem('firmypower-listening-history')||'[]');if(Array.isArray(raw))listeningHistory=raw.slice(0,300);}catch{listeningHistory=[];}}
function writeListeningHistory(){try{localStorage.setItem('firmypower-listening-history',JSON.stringify(listeningHistory.slice(0,300)));}catch{ /* noop */ }}
function recordPlay(track){if(!track)return;const key=trackKey(track);const existing=listeningHistory.find(x=>x.key===key);if(existing){existing.count=(existing.count||0)+1;existing.lastPlayed=Date.now();existing.track={...existing.track,...track};}else listeningHistory.unshift({key,count:1,lastPlayed:Date.now(),track:{...track}});listeningHistory=listeningHistory.sort((a,b)=>(b.count||0)-(a.count||0)).slice(0,300);writeListeningHistory();}
function myWave(limit=50){const pool=allTracks();if(!pool.length)return [];const history=listeningHistory.slice();const frequent=history.sort((a,b)=>(b.count||0)-(a.count||0)||(b.lastPlayed||0)-(a.lastPlayed||0)).map(x=>x.track).filter(Boolean);const scored=pool.map(track=>{const h=history.find(x=>x.key===trackKey(track));const count=h?.count||0;const recency=h?.lastPlayed?Math.max(0,1-(Date.now()-h.lastPlayed)/(1000*60*60*24*30)):0;return {track,score:count*5+recency*3+(track.playlistName?1:0)};}).sort((a,b)=>b.score-a.score);const result=[];const seen=new Set();function add(track){const key=trackKey(track);if(!key||seen.has(key))return;seen.add(key);result.push(track);}for(const track of frequent.slice(0,Math.ceil(limit*.35)))add(track);for(const item of scored)add(item.track);const rest=pool.filter(track=>!seen.has(trackKey(track)));for(let i=rest.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[rest[i],rest[j]]=[rest[j],rest[i]];}for(const track of rest)add(track);return result.slice(0,limit);}

/* ===== «Моя волна» — как в VK: локальная база + рекомендации VK, автопродление ===== */
function waveSeed(){const h=listeningHistory.slice().sort((a,b)=>(b.count||0)-(a.count||0));return h.map(x=>x.track).filter(Boolean).slice(0,5);}
async function fetchWaveChunk(limit=20){
  const out=[];
  try{
    const seeds=waveSeed();
    for(const seed of seeds.slice(0,2)){
      const target=(seed&&seed.ownerId&&seed.audioId)?`${seed.ownerId}_${seed.audioId}`:'';
      try{
        const res=await window.firmy.remoteMusicRecommendations(limit,target);
        const arr=Array.isArray(res)?res:((res&&res.items)||[]);
        if(arr.length){out.push(...arr);break;}
      }catch{ /* try next seed */ }
    }
    if(!out.length){
      try{const res=await window.firmy.remoteMusicRecommendations(limit,'');const arr=Array.isArray(res)?res:((res&&res.items)||[]);if(arr.length)out.push(...arr);}catch{ /* offline */ }
    }
  }catch{ /* noop */ }
  return out.filter(t=>t&&(t.src||t.originalSrc||t.title));
}
function dedupeWave(list){const seen=new Set();const out=[];for(const t of list){const k=trackKey(t);if(!k||seen.has(k))continue;seen.add(k);out.push(t);}return out;}
async function extendWave(){
  if(waveBusy||!waveMode)return false;
  waveBusy=true;
  try{
    const chunk=await fetchWaveChunk(24);
    if(!chunk.length)return false;
    const merged=dedupeWave([...currentQueue,...chunk]);
    const added=merged.length-currentQueue.length;
    if(added>0){currentQueue=merged;explicitQueue=true;emit();}
    return added>0;
  }catch{return false;}
  finally{waveBusy=false;}
}
async function startWave(limit=30){
  const local=myWave(limit);
  const remote=await fetchWaveChunk(limit);
  let list=dedupeWave([...remote,...local]);
  if(!list.length)list=dedupeWave([...local,...remote]);
  if(!list.length)return {ok:false,error:'Нет треков для «Моей волны». Добавь музыку или подключи VK.'};
  waveMode=true;
  currentPlaylistId='__all__';
  currentQueue=list.slice(0,Math.max(10,limit));
  explicitQueue=true;
  currentTrackId='';
  const started=await playTrack(currentQueue[0],currentQueue);
  if(started&&started.ok===false)return {ok:false,error:started.error||'Не удалось запустить волну'};
  return {ok:true,count:currentQueue.length,source:remote.length?'vk':'local'};
}
function stopWave(){waveMode=false;emit();}
async function keepWaveAlive(){
  if(!waveMode||waveBusy)return;
  const list=queue();
  const i=currentIndex();
  if(i>=0&&i>=list.length-4)await extendWave();
}
function trackTitle(track){return track?.title||track?.name||'Без названия';}
  function trackSource(track){return track?.src||track?.path||track?.url||track?.location||'';}
  function generatedArtwork(track){const key=`${track?.artist||''}-${trackTitle(track)}`;if(artworkCache.has(key))return artworkCache.get(key);const canvas=document.createElement('canvas');canvas.width=256;canvas.height=256;const c=canvas.getContext('2d');let hash=0;for(const ch of key)hash=(hash*31+ch.charCodeAt(0))>>>0;const hue1=hash%360;const hue2=(hue1+80+(hash%120))%360;const g=c.createLinearGradient(0,0,256,256);g.addColorStop(0,`hsl(${hue1} 90% 45%)`);g.addColorStop(1,`hsl(${hue2} 90% 35%)`);c.fillStyle=g;c.fillRect(0,0,256,256);c.fillStyle='rgba(255,255,255,.16)';c.beginPath();c.arc(190,55,85,0,Math.PI*2);c.fill();c.fillStyle='rgba(255,255,255,.95)';c.font='bold 72px Segoe UI';c.textAlign='center';c.fillText((track?.artist||trackTitle(track)).slice(0,1).toUpperCase(),128,155);const data=canvas.toDataURL('image/png');artworkCache.set(key,data);return data;}

  async function playTrack(track,queueList=null){if(!track)return {ok:false};lastError='';const newId=track.id||trackSource(track);if(newId!==currentTrackId){lyrics={ok:true,found:false,syncedLines:[],plainLines:[]};transcriptionKey='';transcriptionRunning=false;emit();}currentTrack=track;currentTrackId=newId;if(Array.isArray(queueList)&&queueList.length){currentQueue=queueList;explicitQueue=true;}else{currentQueue=queue();}await ensureContext();recordPlay(track);let src=trackSource(track);if(!src&&track.originalSrc)src=track.originalSrc;if(!src){lastError='Нет источника трека';emit();return {ok:false,error:lastError};}try{const prepared=await window.firmy.prepareMusicSource(src);currentSource=prepared;userPause=true;/* пауза при смене трека — это НЕ системная, resumeInBackground не должен её «лечить» */audio.pause();if(hls){hls.destroy();hls=null;}corsFallback=false;try{ if(eqBypassed && audioConnected) connectEqChain(); }catch{} try{ if(!bgActive) audio.crossOrigin='anonymous';}catch{ /* в фоне сырому элементу CORS не нужен */ } if(/\.m3u8(?:$|[?#])/i.test(prepared)&&window.Hls&&window.Hls.isSupported()&&!prepared.startsWith('file:')&&!bgActive){hls=new window.Hls();hls.loadSource(prepared);hls.attachMedia(audio);}else{audio.src=prepared;audio.load();}audio.playbackRate=clamp(eq.speed,.25,4);applyEQ();await audio.play();lastError='';await refreshLyrics();emit();return {ok:true};}catch(err){const msg=(err&&err.message)||String(err);if(/interrupted by a call to (pause|load|stop)/i.test(msg))return {ok:true,interrupted:true};lastError=msg;emit();return {ok:false,error:lastError};}}
  async function playAt(index){const list=queue();if(!list.length)return {ok:false};const i=((Number(index)||0)%list.length+list.length)%list.length;return playTrack(list[i],list);}
  function currentIndex(){const list=queue();const i=list.findIndex(x=>x.id===currentTrackId);if(i!==-1)return i;return list.findIndex(x=>trackSource(x)===currentSource);}
  async function next(){
    if(skipping)return;skipping=true;
    try{
      if(eq.repeat==='one'){audio.currentTime=0;await audio.play();return;}
      const list=queue();
      if(!list.length){
        // Нет очереди: для встроенного плеера зацикливать mediaCommand нельзя —
        // main вернёт команду обратно в рендер и получится бесконечный цикл IPC.
        if(currentTrack){audio.pause();emit();return;}
        await window.firmy.mediaCommand('next');return;
      }
      let i=currentIndex();if(i<0)i=0;
      let nextIndex=i+1;
      if(eq.shuffle&&list.length>1){let guard=0;do{nextIndex=Math.floor(Math.random()*list.length);guard++;}while(nextIndex===i&&guard<24);}
      if(nextIndex>=list.length){
        if(eq.repeat==='all'||eq.repeat==='playlist')nextIndex=0;
        else{audio.pause();audio.currentTime=audio.duration||0;emit();return;}
      }
      await playTrack(list[nextIndex],list);
      keepWaveAlive();
    } finally { skipping=false; }
  }
  async function previous(){
    if(skipping)return;skipping=true;
    try{
      const list=queue();
      if(!list.length){
        if(currentTrack){audio.currentTime=0;emit();return;}
        await window.firmy.mediaCommand('previous');return;
      }
      if((audio.currentTime||0)>3){audio.currentTime=0;emit();return;}
      let i=currentIndex();if(i<0)i=0;
      let prev=i-1;
      if(prev<0)prev=(eq.repeat==='all'||eq.repeat==='playlist')?list.length-1:0;
      await playTrack(list[prev],list);
    } finally { skipping=false; }
  }
  async function toggle(){if(!currentTrack){if(queue().length)return playAt(0);await window.firmy.mediaCommand('toggle');return;}if(audio.paused){userPause=false;/* хотим играть: даже если play() сейчас отклонят — сторож повторит */try{await ensureContext();await audio.play();}catch(err){bgLog('toggle: play failed: '+((err&&err.message)||err));if(pageHidden()&&!bgActive)ensureRawIfGraphDead();}}else{userPause=true;audio.pause();}emit();}
  async function pause(){userPause=true;audio.pause();emit();}
  async function stop(){userPause=true;audio.pause();audio.currentTime=0;positionMs=0;emit();}
  function seek(ms){
    const target=Math.max(0,Number(ms)||0);
    positionMs=target;
    if(Number.isFinite(audio.duration)&&audio.duration>0){pendingSeekMs=0;audio.currentTime=clamp(target/1000,0,audio.duration);}
    else{pendingSeekMs=target;}
    emit();
  }
  function seekPercent(percent){
    const dur=(Number.isFinite(audio.duration)&&audio.duration>0)?audio.duration*1000:durationMs;
    if(dur>0) seek(dur*clamp(percent,0,100)/100);
  }
  function seekRatio(ratio){ seekPercent(clamp(Number(ratio)||0,0,1)*100); }
  function getRangeGain(minFreq,maxFreq){const bands=(eq.bands||[]).filter(band=>(band.frequency||0)>=minFreq&&(band.frequency||0)<maxFreq);if(!bands.length)return 0;return Math.round((bands.reduce((sum,band)=>sum+(Number(band.gain)||0),0)/bands.length)*10)/10;}
  function setRangeGain(minFreq,maxFreq,value){const bands=[...(eq.bands||cloneBands())].map(band=>{const frequency=Number(band.frequency)||0;return frequency>=minFreq&&frequency<maxFreq?{...band,gain:clamp(value,-24,24)}:{...band};});eq={...eq,bands,preset:'custom'};applyEQ();saveEQ();}
  function setBass(value){setRangeGain(20,250,value);}function setMid(value){setRangeGain(250,4000,value);}function setTreble(value){setRangeGain(4000,20001,value);}function setFullness(value){eq={...eq,fullness:clamp(value,0,1),preset:'custom'};applyEQ();saveEQ();}
  function setVolume(value){const v=clamp(value,0,10);eq={...eq,volume:v};applyVolumeNodes();saveEQ();}
  function setSpeed(value){const v=clamp(value,.25,4);eq={...eq,speed:v};audio.playbackRate=v;saveEQ();}
  function setShuffle(value){eq={...eq,shuffle:Boolean(value)};saveEQ();}
  function setRepeat(value){eq={...eq,repeat:['off','all','one'].includes(value)?value:'off'};saveEQ();}
  function setPlaylist(id){currentPlaylistId=id;explicitQueue=false;waveMode=false;currentQueue=currentPlaylist()?.tracks||[];emit();}
  function setSearch(q){searchQuery=String(q||'');emit();}
  function setFilter(value){filter=value||'all';emit();}
  function setLyrics(text){if(!currentTrack)return;const parsed=parseLrc(text);if(parsed.length){lyrics={ok:true,found:true,syncedLines:parsed,plainLines:parsed.map(x=>x.text),source:'manual'};currentTrack={...currentTrack,syncedLyrics:text};}else{lyrics={ok:true,found:Boolean(text),syncedLines:[],plainLines:String(text||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean),source:'manual'};currentTrack={...currentTrack,plainLyrics:text};}emit();}
  async function refreshLyrics(force=false){if(!currentTrack)return;const key=`${currentTrack.id||''}|${currentTrack.artist||''}|${currentTrack.title||''}|${currentTrack.album||''}`;if(!force&&key===lyricsKey&&lyrics.found)return;if(force){transcriptionKey='';}lyricsKey=key;if(currentTrack.syncedLyrics){lyrics={ok:true,found:true,syncedLines:parseLrc(currentTrack.syncedLyrics),plainLines:String(currentTrack.syncedLyrics).replace(/\[[^\]]+\]/g,'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean),source:'manual'};emit();return;}if(currentTrack.plainLyrics){lyrics={ok:true,found:true,syncedLines:[],plainLines:String(currentTrack.plainLyrics).split(/\r?\n/).map(x=>x.trim()).filter(Boolean),source:'manual'};emit();return;}try{ lyrics={ok:true,found:false,loading:true,syncedLines:[],plainLines:[]}; emit();
    const got=await window.firmy.getLyrics(currentTrack);
    // ГОНКА ТЕКСТОВ: запрос идёт до 30с (4 источника LRCLIB/VK). Пока ждали,
    // пользователь мог переключить трек — чужой текст применяем ТОЛЬКО если
    // ключ трека всё ещё тот же, иначе песня показывала бы текст другой песни.
    if(key!==lyricsKey) return;
    lyrics=got;
  }catch(err){ if(key!==lyricsKey) return; lyrics={ok:false,found:false,error:err.message}; }
    normalizeLyrics();
    if(!lyrics||!lyrics.found){ scheduleTranscription(key); }
    emit();}

  /* Внешние источники отдают разные форматы: LRCLIB — секунды ({time}),
     VK — plain-текст без тайминга. Приводим всё к {timeMs,text}, иначе
     currentLyricIndex() всегда возвращает -1 и karaoke-подсветка строки
     не работает (баг «текст песен не синхронизируется»). */
  function normalizeLyrics(){
    if(!lyrics)return;
    const raw=Array.isArray(lyrics.syncedLines)?lyrics.syncedLines:[];
    const plain=Array.isArray(lyrics.plainLines)?lyrics.plainLines.filter(Boolean):[];
    const norm=[];
    for(const l of raw){
      const text=String((l&&l.text)||'').trim(); if(!text)continue;
      let ms=Number(l&&l.timeMs);
      if(!Number.isFinite(ms)) ms=Math.round((Number((l&&l.time)||0))*1000);
      norm.push({timeMs:Math.max(0,ms),text});
    }
    norm.sort((a,b)=>a.timeMs-b.timeMs);
    const usable=norm.length>0 && norm[norm.length-1].timeMs>0;
    lyrics.syncedLines=usable?norm:[];
    if(!usable&&!plain.length&&raw.length){
      lyrics.plainLines=raw.map(l=>String((l&&l.text)||'').trim()).filter(Boolean);
    } else if(usable&&!plain.length){
      lyrics.plainLines=norm.map(l=>l.text);
    }
    if((lyrics.plainLines||[]).length||usable) lyrics.found=true;
  }

  /* Текста нет ни в одном онлайн-источнике — расшифровываем «то, что слышим».     Никогда не блокирует воспроизведение: идёт в фоне, результат подставляется
     в текст, только если пользователь всё ещё на том же треке. */
  let transcriptionKey='';let transcriptionRunning=false;
  function scheduleTranscription(key){
    if(!currentTrack||transcriptionRunning||transcriptionKey===key)return;
    transcriptionKey=key;
    if(typeof window.firmy?.transcribeLyrics!=='function')return;
    transcriptionRunning=true;
    lyrics={...(lyrics||{}),ok:true,found:false,transcribing:true};
    emit();
    window.firmy.transcribeLyrics(14).then(res=>{
      transcriptionRunning=false;
      const nowKey=`${currentTrack?.id||''}|${currentTrack?.artist||''}|${currentTrack?.title||''}|${currentTrack?.album||''}`;
      if(nowKey!==key)return;
      if(res&&res.ok&&res.lines&&res.lines.length){
        const text=res.lines.join('\n');
        const durMs=Number(currentTrack?.durationMs)||durationMs||0;
        const synced=durMs>0?synthesizePlain(res.lines,durMs):[];
        lyrics={ok:true,found:true,syncedLines:synced,plainLines:res.lines,source:'transcribed',transcribing:false,generatedTiming:synced.length>0};
        try{currentTrack={...currentTrack,plainLyrics:text};}catch{ /* noop */ }
      }else{
        lyrics={...(lyrics||{}),ok:true,found:false,transcribing:false,transcribeError:(res&&res.error)||''};
      }
      emit();
    }).catch(()=>{transcriptionRunning=false;lyrics={...(lyrics||{}),ok:true,found:false,transcribing:false};emit();});
  }

  /* Спектр: раньше — бесконечный rAF на 60fps с shadowBlur на КАЖДОМ баре
     и пересозданием canvas каждый кадр — главный источник нагрева телефона.
     Теперь: 30fps, размер canvas меняется только при реальном изменении,
     бары без теней, цикл ОСТАНАВЛИВАЕТСЯ на паузе и стартует по 'play'. */
  function stopSpectrum(){ if(spectrumRaf){ cancelAnimationFrame(spectrumRaf); spectrumRaf=null; } }
  function startSpectrum(){
    if(spectrumRaf) return;
    let last=0; let freqData=null;
    function draw(ts){
      spectrumRaf=requestAnimationFrame(draw);
      const canvas=document.getElementById('spectrum');
      if(!canvas||!analyser) return;
      if(audio.paused){ stopSpectrum(); try{ canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height); }catch{} return; }
      if(ts-last<33) return; // ~30fps — глаз не замечает, нагрев вдвое меньше
      last=ts;
      const dpr=Math.min(2, window.devicePixelRatio||1);
      const width=Math.max(1,Math.round(canvas.clientWidth*dpr));
      const height=Math.max(1,Math.round(canvas.clientHeight*dpr));
      if(canvas.width!==width) canvas.width=width;
      if(canvas.height!==height) canvas.height=height;
      const ctx2=canvas.getContext('2d');
      ctx2.clearRect(0,0,width,height);
      if(!freqData||freqData.length!==analyser.frequencyBinCount) freqData=new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(freqData);
      const bars=48;
      const gap=Math.max(1,width*.004);
      const barWidth=Math.max(1,width/bars-gap);
      const grad=ctx2.createLinearGradient(0,height,0,0);
      grad.addColorStop(0,'#6d717a'); grad.addColorStop(.55,'#c9ccd3'); grad.addColorStop(1,'#ffffff');
      ctx2.fillStyle=grad;
      for(let i=0;i<bars;i++){
        const value=freqData[Math.floor(i*freqData.length/bars)]/255;
        const barHeight=Math.max(2,value*height);
        ctx2.fillRect(i*(barWidth+gap), height-barHeight, barWidth, barHeight);
      }
    }
    spectrumRaf=requestAnimationFrame(draw);
  }

  /* ---------- события АКТИВНОГО элемента (wire на оба элемента) ----------
     Читают переменную audio (= активный элемент) и игнорируют события
     неактуального элемента (e.target!==audio): иначе пауза «старого»
     элемента при уходе/возврате в фон убила бы удержание фонового времени. */
  function onLoadedMetadata(e){
    if(e.target!==audio||swapping) return;
    durationMs=(audio.duration||0)*1000||durationMs;
    if(pendingSeekMs>0&&Number.isFinite(audio.duration)){try{audio.currentTime=clamp(pendingSeekMs/1000,0,audio.duration);}catch{}pendingSeekMs=0;positionMs=(audio.currentTime||0)*1000;}
    emit();
  }
  function onTimeUpdate(e){
    if(e.target!==audio||swapping) return;
    positionMs=(audio.currentTime||0)*1000;
    durationMs=(audio.duration||0)*1000||durationMs;
    emit();
  }
  function onPlay(e){
    if(e.target!==audio||swapping) return;
    userPause=false;bgResumeTries=0;resumeContext();notifyNativeAudio(true);emit();if(!bgActive && !pageHidden()) startSpectrum();window.__fmResumeOnShow=false;updateBgWatch();
    // ГАРАНТИЯ ФОНА: старт на скрытой странице уводим на сырой элемент,
    // ЕСЛИ граф мёртв. Если AudioContext жив — остаёмся на графовом,
    // чтобы эквалайзер действовал и в фоне (см. ensureRawIfGraphDead).
    if(pageHidden() && !bgActive) ensureRawIfGraphDead();
  }
  function onPause(e){
    if(e.target!==audio||swapping) return;
    if(userPause || !currentTrack || audio.ended){
      // Пауза, которую просили сами (кнопка, смена трека) или конец трека —
      // нативу можно спокойно отдать «false», и флаг фонового
      // восстановления гасим: иначе он «воскресил» бы трек по возврату.
      window.__fmResumeOnShow=false;
      notifyNativeAudio(false);
      updateBgWatch();
      emit(); return;
    }
    // СИСТЕМНАЯ пауза: экран погас / звонок. Нативу «false» НЕ отдаём
    // (иначе снимется удержание фонового времени); если граф мёртв —
    // уводим на сырой элемент, если жив — остаёмся и пробуем возобновить.
    window.__fmResumeOnShow=true;
    bgResumeTries=0;
    resumeContext();
    bgLog('system pause on active element (hidden='+pageHidden()+')');
    if(pageHidden()) ensureRawIfGraphDead();
    updateBgWatch();
    resumeInBackground();
    emit();
  }
  /* Пока приложение свёрнуто, таймеры браузера идут медленнее, но play()
     вызывать можно и нужно: пока играет — просто выходим из цикла.
     8 попыток × ~1.3с ≈ 10 секунд; если не вышло (звонок) — дожидаемся
     возврата в приложение, там __fmResumeOnShow отработает как раньше. */
  function resumeInBackground(){
    if(!window.__fmResumeOnShow || !currentTrack) return;
    // Самолечение: страница скрыта, а мы всё ещё на графовом элементе —
    // если граф мёртв, играть на нём бессмысленно (молчит), уводим на сырой.
    ensureRawIfGraphDead();
    if(!audio.paused) return;            // уже пошло — выходим
    if(audio.ended) return;              // конец трека разрулит next()
    if(bgResumeTries>=8) return;
    bgResumeTries++;
    resumeContext();                     // без живого контекста звук не пойдёт
    try{ const p=audio.play(); if(p&&typeof p.catch==='function') p.catch(err=>{ bgLog('resumeInBackground: play rejected: '+((err&&err.message)||err)); }); }catch{}
    setTimeout(resumeInBackground, 1300);
  }
  function onEnded(e){
    if(e.target!==audio||swapping) return;
    if(currentTrack)next(); else emit();
  }
  function onError(e){
    if(e.target!==audio||swapping) return;
    const code=audio.error?audio.error.code:0;
    bgLog('media error: element='+(bgActive?'raw':'fg')+' code='+code+' hidden='+pageHidden());
    if(!corsFallback&&/^https?:/i.test(currentSource||'')&&code){
      corsFallback=true;
      try{audio.removeAttribute('crossorigin');}catch{}
      try{if(ctx&&audioConnected){bypassEqChain();}}catch{}
      const src=currentSource||audio.currentSrc;
      if(src){try{audio.removeAttribute('src');audio.load();audio.src=src;audio.load();audio.play().catch(()=>{});emit();}catch{ /* noop */ }}
      return;
    }
    lastError='Не удалось воспроизвести трек. Проверь формат / URL / CORS / авторизацию / FFmpeg.';emit();
  }
  function wireAudio(el){
    el.addEventListener('loadedmetadata',onLoadedMetadata);
    el.addEventListener('timeupdate',onTimeUpdate);
    el.addEventListener('play',onPlay);
    el.addEventListener('pause',onPause);
    el.addEventListener('ended',onEnded);
    el.addEventListener('error',onError);
    el.addEventListener('volumechange',emit);
    el.addEventListener('ratechange',emit);
  }
  wireAudio(fgEl);wireAudio(bgEl);
  /* ================= УХОД/ВОЗВРАТ В ФОН =================
     swapToBg: активным становится СЫРОЙ элемент (без WebAudio) — это
     РЕЗЕРВНЫЙ путь на случай мёртвого графа: звук в фоне гарантированно
     идёт всегда, но без EQ. В 8.0 вызывается ТОЛЬКО когда граф не годится
     (ensureRawIfGraphDead): пока AudioContext жив, остаёмся на графовом
     элементе и эквалайзер работает в фоне. Позиция/трек/скорость
     переносятся; старый элемент ставится на паузу ПОСЛЕ присвоения
     audio=bgEl, чтобы его pause-событие (e.target!==audio) не сбило
     фоновое удержание. */
  function swapToBg(){
    if(bgActive||swapping||!currentTrack||userPause) return;
    const src=currentSource||audio.currentSrc||audio.src;
    if(!src) return;
    const old=audio;
    const pos=(old.currentTime&&old.currentTime>0)?old.currentTime:((positionMs||0)/1000);
    const rate=old.playbackRate||clamp(eq.speed,.25,4);
    // Сначала поднимаем playback-сессию натива: play() в фоне iOS отклоняет,
    // пока система не видит активную .playback-сессию.
    notifyNativeAudio(true);
    bgLog('swapToBg: pos='+pos.toFixed(1)+' src='+String(src).slice(0,64));
    swapping=true;
    audio=bgEl; bgActive=true; bgPlayFails=0;
    cancelGraphProbe(); lastBgAnalyser=null;
    try{ old.pause(); }catch{}
    try{
      bgEl.pause();
      try{ bgEl.removeAttribute('crossorigin'); }catch{} // сырому элементу CORS не нужен
      bgEl.src=src;
      bgEl.playbackRate=rate;
      try{ bgEl.preservesPitch=fgEl.preservesPitch!==false; }catch{}
      try{ bgEl.volume=clamp(eq.volume,0,1); }catch{}
      let seeked=false;
      const doSeek=()=>{ if(seeked) return; seeked=true; try{ if(pos>0.05) bgEl.currentTime=pos; }catch{} };
      bgEl.addEventListener('loadedmetadata',doSeek,{once:true});
      const p=bgEl.play();
      if(p&&typeof p.catch==='function'){
        p.then(()=>{ bgLog('swapToBg: raw play ok'); doSeek(); })
         .catch(err=>{
            bgPlayFails++;
            bgLog('swapToBg: raw play rejected: '+((err&&err.message)||err)+' (fails='+bgPlayFails+')');
            // В ФОНЕ НЕ ОТКАТЫВАЕМСЬ: откат на графовый элемент = тишина
            // навсегда (WebAudio suspended). Сторож каждые 1.5с повторит
            // play(), а натив тем временем поднимет playback-сессию.
            // Откатываемся только если страница на самом деле видима.
            if(!pageHidden() && bgActive && !userPause && bgPlayFails>=3){
              bgLog('swapToBg: page visible -> rollback to fg element');
              swapToFg();
            }
         });
      } else doSeek();
    }catch(e){ bgLog('swapToBg: threw: '+e); }
    swapping=false;
    stopSpectrum();
    startBgWatch(); // гарантируем повторы, даже если visibilitychange не пришёл
    emit();
  }
  /* swapToFg: возвращаем графовый элемент (EQ/громкость/спектр) и синхроним
     позицию. Если трек сменился, пока были в фоне — перезагружаем src
     (для m3u8 заново под Hls.js). */
  function swapToFg(){
    if(!bgActive||swapping) return;
    const old=bgEl;
    const pos=(old.currentTime&&old.currentTime>0)?old.currentTime:((positionMs||0)/1000);
    const wasPlaying=!old.paused&&!old.ended&&!userPause;
    bgLog('swapToFg: pos='+pos.toFixed(1)+' wasPlaying='+wasPlaying);
    swapping=true;
    audio=fgEl; bgActive=false;
    cancelGraphProbe(); lastBgAnalyser=null; bgProbeTries=0;
    try{ old.pause(); }catch{}
    try{ old.removeAttribute('src'); old.load(); }catch{}
    swapping=false;
    resumeContext();
    const want=currentSource||'';
    const have=fgEl.currentSrc||fgEl.src||'';
    try{
      if(want && have!==want){
        // трек сменился в фоне — перезагружаем графовый элемент
        pendingSeekMs=Math.round(pos*1000);
        try{ fgEl.crossOrigin='anonymous'; }catch{}
        if(/\.m3u8(?:$|[?#])/i.test(want) && window.Hls && window.Hls.isSupported() && !want.startsWith('file:')){
          if(hls){ try{hls.destroy();}catch{} hls=null; }
          hls=new window.Hls(); hls.loadSource(want); hls.attachMedia(fgEl);
        }else{
          fgEl.src=want;
        }
      } else if(pos>0.05 && Number.isFinite(fgEl.duration) && fgEl.duration>0){
        fgEl.currentTime=clamp(pos,0,fgEl.duration);
      } else if(pos>0.05){
        fgEl.currentTime=pos;
      }
      fgEl.playbackRate=clamp(eq.speed,.25,4);
    }catch{ /* noop */ }
    if(wasPlaying){
      const p=fgEl.play(); if(p&&typeof p.catch==='function') p.catch(()=>{});
      startSpectrum();
    }
    emit();
    updateBgWatch();
  }
  /* Триггеры ухода в фон: событие страницы (visibilitychange) И прямой вызов
     из натива (__fmOnAppBackground из didEnterBackground) — второй работает,
     даже если WebKit не меняет visibilityState у WKWebView. Оба идемпотентны. */
  function onAppHidden(){
    bgLog('app hidden: bg='+bgActive+' paused='+audio.paused+' userPause='+userPause);
    // СНАЧАЛА playback-сессия: прерывание EnteringBackground приходит от WebKit
    // в этот же момент — тип должен быть установлен заранее (см. выше) и
    // подтверждён здесь повторно.
    ensureAudioSessionPlayback();
    bgProbeTries=0; // счётчик resume-попыток — на каждую фоновую сессию заново
    // Нативу сразу говорим «играет»: playback-сессия должна быть активна
    // ДО того, как страница попробует play() в фоне.
    if(currentTrack && !userPause && !audio.ended) notifyNativeAudio(true);
    resumeContext();     // граф поднимаем заранее — и для фона, и для возврата
    stopSpectrum();
    // Если граф мёртв — на сырой элемент (как раньше в 7.0). Если жив —
    // остаёмся на графовом: эквалайзер/лимiter/громкость действуют в фоне.
    ensureRawIfGraphDead();
    // Добиваемся уверенности: короткий пробник следит, чтобы WebKit не
    // заморозил обработку уже после ухода в фон.
    if(!bgActive && pageHidden() && !userPause && currentTrack) scheduleGraphProbe();
    updateBgWatch();
  }
  function onAppShown(){
    bgLog('app shown: bg='+bgActive+' paused='+audio.paused);
    cancelGraphProbe();
    lastBgAnalyser=null;
    bgProbeTries=0;
    swapToFg();          // возвращаем EQ/громкость/спектр
    resumeContext();
    if(window.__fmResumeOnShow && currentTrack && audio.paused){
      window.__fmResumeOnShow=false;
      const p=audio.play(); if(p&&typeof p.catch==='function') p.catch(()=>{});
    } else if(!audio.paused){ startSpectrum(); }
    updateBgWatch();
  }
  window.__fmOnAppBackground=onAppHidden;
  window.__fmOnAppForeground=onAppShown;
  /* Конец системной прерывания (звонок/Siri): натив дёргает это после
     повторной активации сессии — возвращаем звук, если просили играть. */
  window.__fmOnAudioInterruptionEnd=function(){
    bgLog('interruption end: paused='+audio.paused+' userPause='+userPause);
    resumeContext();
    if(currentTrack && !userPause && !audio.ended && audio.paused){
      const p=audio.play(); if(p&&typeof p.catch==='function') p.catch(()=>{});
    }
    updateBgWatch();
  };
  if(typeof document!=='undefined'){
    document.addEventListener('visibilitychange',()=>{
      if(document.visibilityState==='hidden') onAppHidden();
      else onAppShown();
    });
  }

  window.FirmyMusic={get audio(){return audio;},EQ_BAND_COUNT,EQ_FREQUENCIES,PRESETS,defaultEQ,getState:snapshot,getEQ:()=>eq,setEQ,setBand,resetEQ,applyPreset,exportEQ,importEQ,listPlaylists:refreshPlaylists,createPlaylist,renamePlaylist,deletePlaylist,duplicatePlaylist,addTracksToCurrent,addFiles,addFolder,addUrl,removeTrack,clearPlaylist,reorder,shufflePlaylist,importPlaylist,exportPlaylist,setPlaylist,playTrack,playAt,next,previous,toggle,pause,stop,seek,seekPercent,seekRatio,setVolume,setSpeed,setShuffle,setRepeat,setSearch,setFilter,setLyrics,refreshLyrics,currentLyric,availableLyric,currentLyricIndex,generatedArtwork,trackTitle,trackSource,fmtTime,clamp,getBass:()=>getRangeGain(20,250),getMid:()=>getRangeGain(250,4000),getTreble:()=>getRangeGain(4000,20001),setBass,setMid,setTreble,setFullness,myWave,allTracks,startWave,stopWave,extendWave,getWave:()=>waveMode,getListeningHistory:()=>listeningHistory,onState(cb){listeners.push(cb);return()=>{listeners=listeners.filter(x=>x!==cb);};},async init(){ensureAudioSessionPlayback();readListeningHistory();window.firmy.onMusicPlayerCommand?.(async ({command,arg}={})=>{try{if(command==='next'||command==='scroll'){if(command==='scroll'&&String(arg||'next')==='previous')await previous();else await next();}else if(command==='previous')await previous();else if(command==='toggle'||command==='playpause'||command==='playPause')await toggle();else if(command==='play'){if(audio.paused)await toggle();}else if(command==='pause')await pause();else if(command==='stop')await stop();else if(command==='rewind')seek(Math.max(0,positionMs-10000));else if(command==='fastForward')seek(positionMs+10000);else if(command==='seek')seek(Number(arg)||0);else if(command==='volume')setVolume(Number(arg));else if(command==='shuffle')setShuffle(arg===true||arg==='true'?true:!eq.shuffle);else if(command==='repeat')setRepeat(arg||'all');}catch{ /* noop */ }});try{const saved=await window.firmy.getSettings();const savedEQ=saved.musicEQ||{};eq={...defaultEQ(),...savedEQ,bands:(savedEQ.bands||cloneBands()).slice(0,EQ_BAND_COUNT)};while(eq.bands.length<EQ_BAND_COUNT)eq.bands.push(cloneBands()[eq.bands.length]);applyEQ();applyVolumeNodes();audio.playbackRate=clamp(eq.speed,.25,4);}catch{ /* noop */ }await refreshPlaylists();startSpectrum();emit();}};
})();
